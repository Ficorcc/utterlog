import { beforeEach, describe, expect, mock, test } from 'bun:test';

/**
 * 说说评论的验证码与黑名单（2026-12-30 补的口子）。
 *
 * 在这之前 `createMomentComment` 既不要验证码也不查 `comment_blacklist`：
 * 站长在后台加的黑名单只挡文章评论，说说这边照收，而且表里连 IP 都不记，
 * 被拦了也查不出是谁发的。这里把规矩与文章评论对齐，并锁住：
 *
 *   - 访客投稿必须先过验证码，不过就 400 且**不落库**；
 *   - 命中黑名单（IP / 邮箱 / @域名 / 网站域名 / 作者名）落 spam；
 *   - 博主本人（服务端验过的管理员）两条都跳过；
 *   - 来源 IP 要写进 author_ip。
 */

const NOW = 1_800_000_000;

let options: Record<string, string> = {};
let captchaOk = true;
let captchaCalls = 0;
let insertParams: unknown[] = [];
let insertCount = 0;

mock.module('../src/backend/db/options', () => ({
  optionValue: async (name: string, fallback = '') => options[name] ?? fallback,
  saveOption: async () => {},
  invalidateOptionCache: () => {},
  readOptionMap: async () => ({}),
}));

mock.module('../src/backend/db/helpers', () => ({
  one: async (sql: string) => (sql.includes('moments') ? { id: 7 } : null),
  many: async (sql: string, params: unknown[] = []) => {
    if (sql.includes('insert into') && sql.includes('moment_comments')) {
      insertCount += 1;
      insertParams = params;
      return [{ id: 500 }];
    }
    return [];
  },
  exec: async () => ({ count: 1 }),
  nowUnix: () => NOW,
  intParam: (v: string | undefined, f = 0) => Number(v ?? f) || f,
  pageParams: () => ({ page: 1, perPage: 20 }),
}));

mock.module('../src/backend/services/comment-captcha', () => ({
  verifyCommentCaptcha: async () => { captchaCalls += 1; return captchaOk; },
  commentCaptchaMode: async () => 'pow',
  commentCaptchaDifficulty: async () => 4,
  commentCaptchaSvgDataUrl: () => 'data:image/svg+xml;base64,',
  createCommentCaptchaChallenge: async () => ({ enabled: true, mode: 'pow', challenge: 'c', difficulty: 4, expires: NOW + 120 }),
  createCommentImageCaptcha: async () => ({ id: 'i', image: 'data:image/svg+xml;base64,' }),
  randomCommentCaptchaCode: () => '1234',
}));

const { createMomentComment } = await import('../src/backend/services/moments');
const { PublicWriteError } = await import('../src/backend/services/public-write');

beforeEach(() => {
  options = {};
  captchaOk = true;
  captchaCalls = 0;
  insertParams = [];
  insertCount = 0;
});

function body(overrides: Record<string, unknown> = {}) {
  return { author_name: '访客', author_email: 'guest@example.com', author_url: '', content: '写得不错', ...overrides };
}

describe('说说评论的验证码', () => {
  test('验证码不过直接 400，且不落库', async () => {
    captchaOk = false;
    await expect(createMomentComment(7, body(), '', { ip: '203.0.113.9' }))
      .rejects.toBeInstanceOf(PublicWriteError);
    expect(captchaCalls).toBe(1);
    expect(insertCount).toBe(0);
  });

  test('验证码通过后正常落 pending', async () => {
    const result = await createMomentComment(7, body(), '', { ip: '203.0.113.9' });
    expect(result.status).toBe('pending');
    expect(insertCount).toBe(1);
  });

  test('博主本人跳过验证码，直接 approved', async () => {
    captchaOk = false;
    const result = await createMomentComment(7, body(), '', { isAdmin: true, ip: '203.0.113.9' });
    expect(result.status).toBe('approved');
    expect(captchaCalls).toBe(0);
  });
});

describe('说说评论的黑名单', () => {
  test('comment_blacklist 里的 IP / 邮箱 / @域名 / 网站域名 / 作者名都判 spam', async () => {
    options.comment_blacklist = [
      '198.51.100.23', 'spam@example.com', '@junkmail.test', 'mcthumb.com', '推广机器人',
    ].join('\n');
    expect((await createMomentComment(7, body(), '', { ip: '198.51.100.23' })).status).toBe('spam');
    expect((await createMomentComment(7, body({ author_email: 'spam@example.com' }), '', { ip: '203.0.113.9' })).status).toBe('spam');
    expect((await createMomentComment(7, body({ author_email: 'a@junkmail.test' }), '', { ip: '203.0.113.9' })).status).toBe('spam');
    expect((await createMomentComment(7, body({ author_url: 'https://www.mcthumb.com/x' }), '', { ip: '203.0.113.9' })).status).toBe('spam');
    expect((await createMomentComment(7, body({ author_name: '推广机器人小助手' }), '', { ip: '203.0.113.9' })).status).toBe('spam');
  });

  test('内置名单同样生效（与文章评论同一份）', async () => {
    expect((await createMomentComment(7, body(), '', { ip: '180.165.52.240' })).status).toBe('spam');
    expect((await createMomentComment(7, body({ author_email: 'kelala@htomail.com' }), '', { ip: '203.0.113.9' })).status).toBe('spam');
  });

  test('相似域名不误伤', async () => {
    options.comment_blacklist = 'mcthumb.com';
    expect((await createMomentComment(7, body({ author_url: 'https://notmcthumb.com/' }), '', { ip: '203.0.113.9' })).status).toBe('pending');
  });

  test('正常访客不受影响', async () => {
    options.comment_blacklist = 'mcthumb.com,198.51.100.23';
    expect((await createMomentComment(7, body({ author_name: 'biotage 仪器爱好者' }), '', { ip: '203.0.113.9' })).status).toBe('pending');
  });

  test('命中黑名单时验证码已经先跑过（顺序与文章评论一致）', async () => {
    options.comment_blacklist = '203.0.113.9';
    await createMomentComment(7, body(), '', { ip: '203.0.113.9' });
    expect(captchaCalls).toBe(1);
  });
});

describe('来源 IP 落库', () => {
  test('author_ip 写进插入参数', async () => {
    await createMomentComment(7, body(), '', { ip: '203.0.113.9' });
    // insert 顺序：moment_id, author_name, author_email, author_url, content,
    // visitor_id, created_at, is_admin, status, author_ip
    expect(insertParams[8]).toBe('pending');
    expect(insertParams[9]).toBe('203.0.113.9');
  });

  test('没传 IP 时写空串而不是 undefined', async () => {
    await createMomentComment(7, body());
    expect(insertParams[9]).toBe('');
  });
});
