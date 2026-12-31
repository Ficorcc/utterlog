import { table } from '../config';
import { one } from '../db/helpers';
import { verifyAccessToken } from './jwt';
import { ADMIN_ACCESS_COOKIE, cookieAuthOriginAllowed, readAdminCookie } from './admin-session-cookie';

export type AuthSession = {
  userId: number;
  role: string;
};

export class AuthRequestError extends Error {
  constructor(public readonly status: 401 | 403, message: string) {
    super(message);
  }
}

export async function authenticateRequest(request: Request): Promise<AuthSession | null> {
  const header = request.headers.get('authorization') || '';
  let token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  let fromCookie = false;
  if (!token) {
    token = readAdminCookie(request, ADMIN_ACCESS_COOKIE).trim();
    fromCookie = Boolean(token);
  }
  if (!token) return null;
  if (fromCookie && !cookieAuthOriginAllowed(request)) {
    throw new AuthRequestError(401, 'Token 无效或已过期');
  }

  let userId: number;
  let tokenVersion: number;
  try {
    ({ userId, tokenVersion } = await verifyAccessToken(token));
  } catch {
    throw new AuthRequestError(401, 'Token 无效或已过期');
  }

  const user = await one<{ role: string; status: string; token_version: number }>(
    `select role, status, coalesce(token_version, 0) as token_version from ${table('users')} where id = $1`,
    [userId],
  );
  if (!user || user.status !== 'active') {
    throw new AuthRequestError(401, 'Token 无效或已过期');
  }
  // 令牌版本对不上 = 这把令牌已经被作废了（登出、改密码、封禁都会 +1）。
  // 以前登出只是前端清掉本地令牌，服务端不吊销 —— 同一个 refresh token
  // 在 30 天内照样能换出新的 access token，等于「登出」只是个界面动作。
  if (Number(user.token_version || 0) !== Number(tokenVersion || 0)) {
    throw new AuthRequestError(401, '登录状态已失效，请重新登录');
  }
  return { userId, role: user.role };
}

export async function requireAdminRequest(request: Request) {
  const session = await authenticateRequest(request);
  if (!session) throw new AuthRequestError(401, 'Token 无效或已过期');
  if (session.role !== 'admin') throw new AuthRequestError(403, '需要管理员权限');
  return session;
}
