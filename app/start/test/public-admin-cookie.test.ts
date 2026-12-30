import { beforeEach, describe, expect, mock, test } from 'bun:test';

/**
 * WB-109：后台登录后，前台文章页回复评论应免验证码。
 *
 * 后台 SPA 与前台站点的 localStorage 令牌刻意分开（保护后台 30 天 refresh
 * token），代价是前台无法识别后台登录态，管理员没点 PoW 验证码直接提交就
 * 收到「验证码错误或已过期」。解法是登录时签发 HttpOnly、2 小时有效的
 * `type=public_admin` cookie：前台 JS 读不到、不能当 Bearer 调后台 API、
 * 登出 / 改密码随 token_version +1 一起失效。
 */

let userRow: { role: string; status: string; token_version: number } | null = null;
let profileRow: { username: string; email: string; nickname: string | null; avatar: string | null } | null = null;

mock.module('../src/backend/db/helpers', () => ({
  one: async (sql: string) => (
    String(sql).includes('token_version') ? userRow : profileRow
  ),
}));

const { signAccessToken } = await import('../src/backend/auth/jwt');
const {
  PUBLIC_ADMIN_COOKIE,
  clearPublicAdminCookieHeader,
  isHttpsRequest,
  publicAdminCookieHeader,
  publicAdminSession,
  publicAdminUserIdFromRequest,
} = await import('../src/backend/auth/public-admin');

const accessToken = await signAccessToken(1, { role: 'admin' }, 0);

function requestWithCookie(cookie?: string) {
  return new Request('https://ficor.net/api/v1/comments', {
    method: 'POST',
    headers: cookie ? { cookie } : {},
  });
}

beforeEach(() => {
  userRow = { role: 'admin', status: 'active', token_version: 0 };
  profileRow = { username: 'Ficor', email: 'ficor@qq.com', nickname: '菲克', avatar: '' };
});

describe('public admin cookie (WB-109)', () => {
  test('签发的 cookie 是 HttpOnly / Secure / SameSite=Lax，且不含 refresh token', async () => {
    const header = await publicAdminCookieHeader(accessToken.token, true);
    expect(header).toBeTruthy();
    expect(header).toStartWith(`${PUBLIC_ADMIN_COOKIE}=`);
    expect(header).toContain('HttpOnly');
    expect(header).toContain('Secure');
    expect(header).toContain('SameSite=Lax');
    expect(header).toContain('Path=/');
    expect(header).toContain('Max-Age=7200');
    expect(header).not.toContain(accessToken.token);
  });

  test('本地 http 不带 Secure，便于开发环境', async () => {
    const header = await publicAdminCookieHeader(accessToken.token, false);
    expect(header).toContain('HttpOnly');
    expect(header).not.toContain('Secure');
  });

  test('反代后 request.url 为 http 时仍按 X-Forwarded-Proto 加 Secure', () => {
    const behindProxy = new Request('http://127.0.0.1:18000/api/v1/auth/login', {
      headers: { 'x-forwarded-proto': 'https' },
    });
    expect(isHttpsRequest(behindProxy)).toBe(true);
    expect(isHttpsRequest(new Request('http://127.0.0.1:18000/api/v1/auth/login'))).toBe(false);
  });

  test('无效 access token 不签发 cookie', async () => {
    expect(await publicAdminCookieHeader('not-a-jwt', true)).toBeNull();
  });

  test('有效 cookie 识别为管理员 userId', async () => {
    const header = await publicAdminCookieHeader(accessToken.token, true);
    expect(await publicAdminUserIdFromRequest(requestWithCookie(header!))).toBe(1);
  });

  test('没有 cookie 返回 0', async () => {
    expect(await publicAdminUserIdFromRequest(requestWithCookie())).toBe(0);
  });

  test('普通 access token 放进 cookie 不能冒充（type/audience 不同）', async () => {
    expect(await publicAdminUserIdFromRequest(requestWithCookie(`${PUBLIC_ADMIN_COOKIE}=${accessToken.token}`))).toBe(0);
  });

  test('篡改后的 cookie 返回 0', async () => {
    const header = await publicAdminCookieHeader(accessToken.token, true);
    const token = header!.split(';')[0].split('=')[1];
    // 改 payload 而不是签名最后一个字符：base64url 末字符的低位可能被解码忽略，
    // 随机改一个字符有概率仍是同一段签名（CI 上偶发过一次）。
    const [h, p, s] = token.split('.');
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    payload.tv = 99;
    const tamperedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const tampered = `${PUBLIC_ADMIN_COOKIE}=${h}.${tamperedPayload}.${s}`;
    expect(await publicAdminUserIdFromRequest(requestWithCookie(tampered))).toBe(0);
  });

  test('登出后 token_version 变化，cookie 立即失效', async () => {
    const header = await publicAdminCookieHeader(accessToken.token, true);
    userRow = { role: 'admin', status: 'active', token_version: 1 };
    expect(await publicAdminUserIdFromRequest(requestWithCookie(header!))).toBe(0);
  });

  test('非管理员 / 停用账号不认', async () => {
    const header = await publicAdminCookieHeader(accessToken.token, true);
    userRow = { role: 'subscriber', status: 'active', token_version: 0 };
    expect(await publicAdminUserIdFromRequest(requestWithCookie(header!))).toBe(0);
    userRow = { role: 'admin', status: 'disabled', token_version: 0 };
    expect(await publicAdminUserIdFromRequest(requestWithCookie(header!))).toBe(0);
  });

  test('publicAdminSession 返回展示用昵称与邮箱', async () => {
    const header = await publicAdminCookieHeader(accessToken.token, true);
    expect(await publicAdminSession(requestWithCookie())).toEqual({ is_admin: false });
    expect(await publicAdminSession(requestWithCookie(header!))).toEqual({
      is_admin: true,
      user: { username: 'Ficor', email: 'ficor@qq.com', nickname: '菲克', avatar: '' },
    });
  });

  test('登出清除 cookie', () => {
    const header = clearPublicAdminCookieHeader(true);
    expect(header).toStartWith(`${PUBLIC_ADMIN_COOKIE}=;`);
    expect(header).toContain('Max-Age=0');
    expect(header).toContain('HttpOnly');
  });
});
