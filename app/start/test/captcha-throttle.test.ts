import { beforeEach, describe, expect, mock, setSystemTime, test } from 'bun:test';
import { EPHEMERAL_MAX_ITEMS, ephemeral } from '../src/backend/store/ephemeral';
import { checkPublicWriteThrottle, resetPublicWriteThrottle } from '../src/server/public-write-throttle';

/**
 * 验证码接口的限流与内存表容量上限。
 *
 * 验证码接口是完全匿名的，而且本身有算力成本（PoW 难度 4，脚本毫秒级可解）。
 * 以前这两个接口一点频控都没有，脚本可以无限刷；每刷一次还往内存表里塞一条，
 * 而那张表原来只有 TTL 没有条数上限，涨的是内存不是数据。
 */

let captchaMode = 'pow';

mock.module('../src/backend/db/options', () => ({
  optionValue: async (name: string, fallback = '') => (name === 'comment_captcha_mode' ? captchaMode : fallback),
  saveOption: async () => {},
  invalidateOptionCache: () => {},
  readOptionMap: async () => ({}),
}));

type RouteHandler = (context: { request: Request; params: Record<string, string> }) => Promise<Response>;

let challengeHandler: RouteHandler;
let imageHandler: RouteHandler;

beforeEach(async () => {
  resetPublicWriteThrottle();
  ephemeral.clear();
  captchaMode = 'pow';
  const challenge = await import('../src/routes/api/v1/captcha/challenge');
  const image = await import('../src/routes/api/v1/captcha/image');
  challengeHandler = (challenge.Route as any).options.server.handlers.GET;
  imageHandler = (image.Route as any).options.server.handlers.GET;
});

/** 造一个带指定来源 IP 的请求。 */
function request(ip: string) {
  return new Request('https://example.com/api/v1/captcha/challenge', {
    headers: { 'x-real-ip': ip },
  });
}

/** 把内存表塞满：全部用不过期的条目，谁都别想再腾出位置。 */
async function fillStore(prefix: string) {
  for (let i = 0; i < EPHEMERAL_MAX_ITEMS; i += 1) {
    await ephemeral.set(`${prefix}:${i}`, 'v');
  }
}

describe('验证码接口的限流作用域', () => {
  test('captcha:request：前 30 次放行，第 31 次拦下', () => {
    for (let i = 0; i < 30; i += 1) {
      expect(checkPublicWriteThrottle('captcha:request', '203.0.113.7')).toBeNull();
    }
    const blocked = checkPublicWriteThrottle('captcha:request', '203.0.113.7');
    expect(blocked?.status).toBe(429);
    expect(Number(blocked?.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  test('429 响应体是标准错误结构', async () => {
    for (let i = 0; i < 30; i += 1) checkPublicWriteThrottle('captcha:request', '203.0.113.8');
    const blocked = checkPublicWriteThrottle('captcha:request', '203.0.113.8');
    const body = await blocked!.json() as { success: boolean; error: { code: string } };
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('RATE_LIMITED');
  });

  test('计数按 IP 隔离，别人的额度不受影响', () => {
    for (let i = 0; i < 31; i += 1) checkPublicWriteThrottle('captcha:request', '203.0.113.9');
    expect(checkPublicWriteThrottle('captcha:request', '203.0.113.9')?.status).toBe(429);
    expect(checkPublicWriteThrottle('captcha:request', '203.0.113.10')).toBeNull();
  });

  test('和别的作用域互不牵连', () => {
    for (let i = 0; i < 31; i += 1) checkPublicWriteThrottle('captcha:request', '203.0.113.12');
    expect(checkPublicWriteThrottle('captcha:request', '203.0.113.12')?.status).toBe(429);
    expect(checkPublicWriteThrottle('comments:create', '203.0.113.12')).toBeNull();
  });
});

describe('验证码接口接入了限流', () => {
  test('challenge 接口：额度用完之前正常返回验证码', async () => {
    const response = await challengeHandler({ request: request('198.51.100.5'), params: {} });
    expect(response.status).toBe(200);
    const body = await response.json() as { success: boolean; data: { mode: string; challenge: string } };
    expect(body.success).toBe(true);
    expect(body.data.mode).toBe('pow');
    // 验证码是真的存进内存表了，不是凭空发了一个 id 出去。
    expect(await ephemeral.get(`captcha:${body.data.challenge}`)).not.toBeNull();
  });

  test('image 接口：额度用完之前正常返回图片验证码', async () => {
    captchaMode = 'image';
    const response = await imageHandler({ request: request('198.51.100.6'), params: {} });
    expect(response.status).toBe(200);
    const body = await response.json() as { success: boolean; data: { id: string } };
    expect(body.success).toBe(true);
    expect(await ephemeral.get(`captcha:img:${body.data.id}`)).not.toBeNull();
  });

  test('challenge 接口：额度用完返回 429，而且不再往内存表里写', async () => {
    for (let i = 0; i < 30; i += 1) {
      await challengeHandler({ request: request('198.51.100.7'), params: {} });
    }
    const before = (await ephemeral.scan('captcha:')).length;
    const response = await challengeHandler({ request: request('198.51.100.7'), params: {} });
    expect(response.status).toBe(429);
    // 限流排在最前面：被拦下的请求连验证码都不生成。
    expect((await ephemeral.scan('captcha:')).length).toBe(before);
  });

  test('image 接口：额度用完返回 429', async () => {
    captchaMode = 'image';
    for (let i = 0; i < 30; i += 1) {
      await imageHandler({ request: request('198.51.100.8'), params: {} });
    }
    const response = await imageHandler({ request: request('198.51.100.8'), params: {} });
    expect(response.status).toBe(429);
  });
});

describe('内存表的容量上限', () => {
  test('正常写入返回 true', async () => {
    expect(await ephemeral.set('captcha:probe', '4:100', 120)).toBe(true);
    expect(await ephemeral.get('captcha:probe')).toBe('4:100');
  });

  test('写满之后拒绝写入 —— 返回 false，不是假装存上了', async () => {
    await fillStore('fill');
    expect(await ephemeral.set('captcha:overflow', 'v', 120)).toBe(false);
    expect(await ephemeral.get('captcha:overflow')).toBeNull();
  });

  test('表里有过期条目时先淘汰过期条目，再写进去', async () => {
    const now = Date.now();
    await ephemeral.set('captcha:short', 'v', 1);
    await fillStore('fill2');
    expect(await ephemeral.get('captcha:short')).toBe('v');

    setSystemTime(now + 2000);
    try {
      expect(await ephemeral.set('captcha:after-evict', 'v', 120)).toBe(true);
      expect(await ephemeral.get('captcha:short')).toBeNull();
      expect(await ephemeral.get('captcha:after-evict')).toBe('v');
    } finally {
      setSystemTime();
    }
  });

  test('覆盖已有的 key 不占新名额', async () => {
    await ephemeral.set('captcha:stable', 'v', 120);
    await fillStore('fill3');
    expect(await ephemeral.set('captcha:stable', 'v2', 120)).toBe(true);
    expect(await ephemeral.get('captcha:stable')).toBe('v2');
  });
});

describe('内存表写不进去时验证码接口明确报错', () => {
  test('challenge 接口返回 503，而不是发一个根本验不过的 challenge', async () => {
    await fillStore('fill4');
    const response = await challengeHandler({ request: request('198.51.100.20'), params: {} });
    expect(response.status).toBe(503);
    const body = await response.json() as { success: boolean; error: { code: string } };
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('CAPTCHA_UNAVAILABLE');
  });

  test('image 接口返回 503，而不是发一张根本验不过的图片', async () => {
    captchaMode = 'image';
    await fillStore('fill5');
    const response = await imageHandler({ request: request('198.51.100.21'), params: {} });
    expect(response.status).toBe(503);
    const body = await response.json() as { success: boolean; error: { code: string } };
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('CAPTCHA_UNAVAILABLE');
  });
});
