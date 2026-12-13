import { jwtVerify } from 'jose';
import { safeHttpUrl } from '@shared/safe-url';
import { verifyFederationRequest } from './signature';

/**
 * 联邦评论 / 联邦关注的身份判定。
 *
 * 这个函数是**纯逻辑**：密钥都由调用方传进来，所以不需要数据库就能测。
 * 真正的取舍都在这儿：
 *
 *   1. 本站自己签发的令牌（管理员在后台「设置 → 第三方服务 → 联邦」签发）
 *      —— 用本站 JWT 密钥本地验签，issuer 必须是本站。过了这一关就等于
 *      「本站管理员授权过这次发言」，所以直接 approved。
 *
 *   2. 对端用共享密钥（federation_webhook_secret）签名的请求
 *      —— 对端是可信站点，但它报上来的昵称、邮箱、主页仍是对端自报，
 *      所以只落 pending，让站长过一眼。
 *
 *   3. 两者都不是 —— **拒绝**。不落库、不建通知、不写友链。
 *
 * 注意这里**不再有任何「去问对端自己的服务器」的逻辑**：信任的锚点必须是
 * 攻击者拿不到的东西，而攻击者自己的服务器显然不算。
 */

/** 对端请求体里可以带作者信息（HMAC 路径用） */
export interface FederatedPayload {
  post_id?: unknown;
  content?: unknown;
  author_name?: unknown;
  author_email?: unknown;
  author_url?: unknown;
  federation_token?: unknown;
  token?: unknown;
  [key: string]: unknown;
}

/** 请求本身的元信息（签名要用） */
export interface FederatedRequestContext {
  method: string;
  path: string;
  timestamp: string;
  signature: string;
  body: string;
}

export interface FederatedAuthOptions {
  /** 本站自己的 JWT 密钥 */
  localJwtSecret: string;
  /** 共享密钥（对端用它签名） */
  peerSecret: string;
  /** 本站地址 —— 本地令牌的 issuer 必须是它 */
  appUrl: string;
  /** 当前时间（Unix 秒） */
  now: number;
}

export type FederatedAuthResult =
  | {
      ok: true;
      /** approved = 本站令牌授权过；pending = 对端签名可信但作者信息是自报的 */
      status: 'approved' | 'pending';
      via: 'local_token' | 'peer_signature';
      author: string;
      email: string;
      url: string;
    }
  | { ok: false; reason: string };

const MAX_AUTHOR_LENGTH = 100;
const MAX_EMAIL_LENGTH = 150;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function clampText(value: unknown, max: number, fallback: string): string {
  const text = String(value ?? '').trim();
  if (!text) return fallback;
  return text.slice(0, max);
}

function normalizeEmail(value: unknown): string {
  const email = String(value ?? '').trim().slice(0, MAX_EMAIL_LENGTH);
  return EMAIL_PATTERN.test(email) ? email : '';
}

/**
 * 判定一个联邦请求是否可信，以及可信到什么程度。
 *
 * 任何一条不通过都返回 ok:false，绝不「降级放行」。
 */
export async function resolveFederatedAuth(
  payload: FederatedPayload,
  context: FederatedRequestContext,
  options: FederatedAuthOptions,
): Promise<FederatedAuthResult> {
  // ---- 1) 本站签发的令牌 ----
  const token = String(payload.federation_token || payload.token || '').trim();
  if (token && options.localJwtSecret) {
    try {
      const verified = await jwtVerify(
        token,
        new TextEncoder().encode(options.localJwtSecret),
        { issuer: options.appUrl },
      );
      const claims = verified.payload as Record<string, any>;
      return {
        ok: true,
        status: 'approved',
        via: 'local_token',
        author: clampText(claims.nickname || claims.username, MAX_AUTHOR_LENGTH, '联邦访客'),
        email: normalizeEmail(claims.email),
        url: safeHttpUrl(claims.site || claims.iss || ''),
      };
    } catch {
      // 不是本站签的（或者压根没签）→ 走下面的共享密钥路径
    }
  }

  // ---- 2) 对端共享密钥签名 ----
  const check = verifyFederationRequest(options.peerSecret, {
    method: context.method,
    path: context.path,
    timestamp: context.timestamp,
    body: context.body,
    signature: context.signature,
    now: options.now,
  });
  if (check.ok) {
    return {
      ok: true,
      status: 'pending',
      via: 'peer_signature',
      author: clampText(payload.author_name || payload.nickname || payload.author, MAX_AUTHOR_LENGTH, '联邦访客'),
      email: normalizeEmail(payload.author_email || payload.email),
      url: safeHttpUrl(payload.author_url || payload.site || payload.url || ''),
    };
  }

  // ---- 3) 都不通过 → 拒绝 ----
  return { ok: false, reason: check.reason };
}
