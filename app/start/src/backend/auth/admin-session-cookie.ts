import { config } from '../config';
import { isHttpsRequest } from './public-admin';

/**
 * HttpOnly 后台会话 Cookie（2026-12-31）。
 *
 * 后台此前把 access/refresh token 存在同源 localStorage，公开站点上的任意
 * 同源脚本（第三方脚本、XSS）都能读到 30 天有效的 refresh token。这里改成
 * HttpOnly + Secure + SameSite=Strict 的会话 Cookie：JS 读不到，跨站请求也
 * 不会带上。Bearer 方案继续保留给 API 客户端与测试，admin SPA 只用 Cookie。
 */
export const ADMIN_ACCESS_COOKIE = 'utterlog_admin_access';
export const ADMIN_REFRESH_COOKIE = 'utterlog_admin_refresh';
const ACCESS_TTL_SECONDS = 86400;
const REFRESH_TTL_SECONDS = 30 * 86400;

function cookieSuffix(ttl: number, request: Request) {
  return `; Path=/; Max-Age=${ttl}; HttpOnly; SameSite=Strict${isHttpsRequest(request) ? '; Secure' : ''}`;
}

export function readAdminCookie(request: Request, name: string): string {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    if (!trimmed.startsWith(`${name}=`)) continue;
    try {
      return decodeURIComponent(trimmed.slice(name.length + 1));
    } catch {
      return '';
    }
  }
  return '';
}

/**
 * Cookie 版后台令牌只接受同站请求：不带 Origin 的非浏览器请求（curl/测试）
 * 放行，带 Origin 时必须与配置的 APP_URL / CORS 白名单一致；任何跨站
 * 非安全方法请求都拒绝（SameSite=Strict 之外的第二道 CSRF 防线）。
 */
export function cookieAuthOriginAllowed(request: Request): boolean {
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  const origin = request.headers.get('origin');
  if (!origin) return true;
  let allowed: string[] = [];
  try {
    allowed = config.corsOrigin.split(',').map((value) => value.trim()).filter(Boolean);
    if (allowed.length === 0) allowed = [new URL(config.appUrl).origin];
    else if (config.corsOrigin !== '*') allowed = allowed.map((value) => new URL(value).origin);
  } catch {
    return false;
  }
  if (allowed.includes('*')) return true;
  return allowed.includes(origin);
}

export function withAdminSessionCookies(
  response: Response,
  request: Request,
  tokens: { access_token?: unknown; refresh_token?: unknown } | null | undefined,
) {
  if (!tokens) return response;
  if (typeof tokens.access_token === 'string' && tokens.access_token) {
    response.headers.append(
      'set-cookie',
      `${ADMIN_ACCESS_COOKIE}=${encodeURIComponent(tokens.access_token)}${cookieSuffix(ACCESS_TTL_SECONDS, request)}`,
    );
  }
  if (typeof tokens.refresh_token === 'string' && tokens.refresh_token) {
    response.headers.append(
      'set-cookie',
      `${ADMIN_REFRESH_COOKIE}=${encodeURIComponent(tokens.refresh_token)}${cookieSuffix(REFRESH_TTL_SECONDS, request)}`,
    );
  }
  return response;
}

export function withClearedAdminSessionCookies(response: Response, request: Request) {
  const clear = (name: string) =>
    `${name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict${isHttpsRequest(request) ? '; Secure' : ''}`;
  response.headers.append('set-cookie', clear(ADMIN_ACCESS_COOKIE));
  response.headers.append('set-cookie', clear(ADMIN_REFRESH_COOKIE));
  return response;
}
