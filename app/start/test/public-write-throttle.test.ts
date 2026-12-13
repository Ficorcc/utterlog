import { beforeEach, describe, expect, test } from 'bun:test';
import { checkPublicWriteThrottle, resetPublicWriteThrottle } from '../src/server/public-write-throttle';
import { readJsonBody } from '../src/server/read-body';
import { PublicWriteError } from '../src/backend/services/public-write';

describe('公开写接口限流', () => {
  beforeEach(() => resetPublicWriteThrottle());

  test('友链申请 10 分钟放行 5 次，第 6 次拦下', () => {
    for (let i = 0; i < 5; i += 1) {
      expect(checkPublicWriteThrottle('links:apply', '1.2.3.4')).toBeNull();
    }
    const blocked = checkPublicWriteThrottle('links:apply', '1.2.3.4');
    expect(blocked?.status).toBe(429);
    expect(Number(blocked?.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  test('计数按 IP 隔离，一个人被限不影响别人', () => {
    for (let i = 0; i < 6; i += 1) checkPublicWriteThrottle('links:apply', '1.2.3.4');
    expect(checkPublicWriteThrottle('links:apply', '5.6.7.8')).toBeNull();
  });

  test('计数按作用域隔离', () => {
    for (let i = 0; i < 6; i += 1) checkPublicWriteThrottle('links:apply', '1.2.3.4');
    expect(checkPublicWriteThrottle('other:scope', '1.2.3.4')).toBeNull();
  });

  test('未知作用域一律放行', () => {
    for (let i = 0; i < 100; i += 1) {
      expect(checkPublicWriteThrottle('nothing', '1.2.3.4')).toBeNull();
    }
  });

  test('429 响应体是标准错误结构', async () => {
    for (let i = 0; i < 5; i += 1) checkPublicWriteThrottle('links:apply', '9.9.9.9');
    const blocked = checkPublicWriteThrottle('links:apply', '9.9.9.9');
    const body = await blocked!.json() as { success: boolean; error: { code: string } };
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('RATE_LIMITED');
  });
});

describe('请求体读取', () => {
  test('正常 JSON 解析成对象', async () => {
    const request = new Request('https://example.com/api/v1/links/apply', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Example', url: 'https://example.com' }),
    });
    expect(await readJsonBody(request, 8 * 1024)).toEqual({ name: 'Example', url: 'https://example.com' });
  });

  test('非法 JSON 变成空对象，交给业务校验报错', async () => {
    const request = new Request('https://example.com/api/v1/links/apply', {
      method: 'POST',
      body: 'not json',
    });
    expect(await readJsonBody(request, 8 * 1024)).toEqual({});
  });

  test('超过上限的请求体被拒 —— 边读边计数，不是读完再检查', async () => {
    const request = new Request('https://example.com/api/v1/links/apply', {
      method: 'POST',
      body: 'x'.repeat(20 * 1024),
    });
    expect(readJsonBody(request, 8 * 1024)).rejects.toBeInstanceOf(PublicWriteError);
  });

  test('带 content-length 的超大请求在读之前就被拒', async () => {
    const request = new Request('https://example.com/api/v1/links/apply', {
      method: 'POST',
      headers: { 'content-length': String(100 * 1024) },
      body: 'x'.repeat(10),
    });
    expect(readJsonBody(request, 8 * 1024)).rejects.toBeInstanceOf(PublicWriteError);
  });
});
