import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { config, table } from '../config';
import { one } from '../db/helpers';
import { verifyToken } from './jwt';

/**
 * 前台「已登录管理员」的轻量凭证（WB-109）。
 *
 * 后台 SPA 与前台站点刻意不共用 localStorage 里的令牌（后台 refresh token
 * 30 天有效，不能暴露给公开站点上的任意脚本）。结果就是站长在 `/admin`
 * 登录之后，文章页的 CommentForm 仍把自己当匿名访客，要求点 PoW 验证码，
 * 没点就直接提交会收到「验证码错误或已过期」。
 *
 * 这里用一枚 HttpOnly Cookie 解决：登录/刷新时由服务端签发一枚
 * `type=public_admin`、2 小时有效、仅用于公开投稿识别管理员身份的短令牌；
 * 前台 JS 读不到它，它也不能充当 Bearer token 调后台 API
 * （`authenticateRequest` 只认 Bearer，且这枚令牌的 audience 与类型都不同）。
 * 登出 / 改密码后用户的 token_version +1，这枚 cookie 同时失效。
 */
export const PUBLIC_ADMIN_COOKIE = 'utterlog_public_admin';
const AUDIENCE = 'utterlog-public-admin';
const TTL_SECONDS = 2 * 60 * 60;
const SECRET = new TextEncoder().encode(config.jwtSecret);

function cookieSuffix(isHttps: boolean) {
  return `; Path=/; Max-Age=${TTL_SECONDS}; HttpOnly; SameSite=Lax${isHttps ? '; Secure' : ''}`;
}

export function clearPublicAdminCookieHeader(isHttps: boolean) {
  return `${PUBLIC_ADMIN_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${isHttps ? '; Secure' : ''}`;
}

export function isHttpsRequest(request: Request) {
  // Caddy 终结 TLS 后反代到 FrankenPHP，应用看到的 request.url 是 http://；
  // 必须同时看 X-Forwarded-Proto，否则 Secure 标志会漏掉。
  const forwarded = (request.headers.get('x-forwarded-proto') || '')
    .split(',')[0].trim().toLowerCase();
  return forwarded === 'https' || new URL(request.url).protocol === 'https:';
}

export async function withPublicAdminCookie(response: Response, request: Request, accessToken: unknown) {
  const header = await publicAdminCookieHeader(accessToken, isHttpsRequest(request));
  if (header) response.headers.set('set-cookie', header);
  return response;
}

export function withClearedPublicAdminCookie(response: Response, request: Request) {
  response.headers.set('set-cookie', clearPublicAdminCookieHeader(isHttpsRequest(request)));
  return response;
}

/** 从刚签发的 access token 读取 userId / tokenVersion，签发前台专用 cookie。 */
export async function publicAdminCookieHeader(accessToken: unknown, isHttps: boolean): Promise<string | null> {
  if (typeof accessToken !== 'string' || !accessToken) return null;
  let userId: number;
  let tokenVersion: number;
  try {
    ({ userId, tokenVersion } = await verifyToken(accessToken));
  } catch {
    return null;
  }
  const token = await new SignJWT({ type: 'public_admin', tv: tokenVersion })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer('utterlog-app')
    .setAudience(AUDIENCE)
    .setSubject(String(userId))
    .setIssuedAt()
    .setExpirationTime(`${TTL_SECONDS}s`)
    .setJti(randomUUID())
    .sign(SECRET);
  return `${PUBLIC_ADMIN_COOKIE}=${encodeURIComponent(token)}${cookieSuffix(isHttps)}`;
}

function readPublicAdminCookie(request: Request): string {
  const header = request.headers.get('cookie') || '';
  const match = header.match(/(?:^|;\s*)utterlog_public_admin=([^;]+)/);
  if (!match) return '';
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return '';
  }
}

/** 校验前台管理员 cookie，返回管理员 userId（无效 / 过期 / 已吊销返回 0）。 */
export async function publicAdminUserIdFromRequest(request: Request): Promise<number> {
  const token = readPublicAdminCookie(request);
  if (!token) return 0;
  try {
    const { userId, tokenVersion, payload } = await verifyToken(token);
    if (payload.type !== 'public_admin' || payload.aud !== AUDIENCE) return 0;
    const user = await one<{ role: string; status: string; token_version: number }>(
      `select role, status, coalesce(token_version, 0) as token_version from ${table('users')} where id = $1`,
      [userId],
    ).catch(() => null);
    if (!user || user.status !== 'active' || user.role !== 'admin') return 0;
    if (Number(user.token_version || 0) !== Number(tokenVersion || 0)) return 0;
    return userId;
  } catch {
    return 0;
  }
}

/** 供前台评论表单查询：「是否已登录管理员」+ 展示用的昵称/邮箱/头像。 */
export async function publicAdminSession(request: Request) {
  const userId = await publicAdminUserIdFromRequest(request);
  if (!userId) return { is_admin: false as const };
  const user = await one<{ username: string; email: string; nickname: string | null; avatar: string | null }>(
    `select username, email, nickname, avatar from ${table('users')} where id = $1`,
    [userId],
  ).catch(() => null);
  if (!user) return { is_admin: false as const };
  return {
    is_admin: true as const,
    user: {
      username: user.username,
      email: user.email,
      nickname: user.nickname || user.username,
      avatar: user.avatar || '',
    },
  };
}
