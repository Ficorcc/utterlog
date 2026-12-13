import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * 联邦请求的签名。
 *
 * 以前「验证」是怎么做的：把 JWT 里那个**由对端自填**的 `iss` 拿去对端服务器上的
 * `/api/v1/federation/verify` 问一句「这令牌有效吗」。问题在于 —— 那个服务器
 * 是攻击者自己的。他回一句 `{"success":true,"data":{"valid":true}}`，站点就以为
 * 对方验过了，把评论直接以「已通过」放出去，昵称、邮箱、主页全由他编。
 *
 * 信任的锚点必须是**攻击者拿不到的东西**。这里用站点自己配的
 * `federation_webhook_secret`：对端用它给请求签名，站点本地验签。
 *
 * 签名方案（对端与本站跑的是同一套 utterlog 代码，所以两边都能实现）：
 *   - `X-Federation-Timestamp`：Unix 秒
 *   - `X-Federation-Signature`：hex(HMAC-SHA256(secret, 待签串))
 *   - 待签串 = METHOD \n PATH \n TIMESTAMP \n sha256hex(原始请求体)
 *
 * 原始请求体参与签名，所以昵称、邮箱、正文都不能在签完之后被改。
 * 时间戳带 10 分钟的窗口，防止把一次合法请求原样重放。
 */

/** 时间戳请求头 */
export const FEDERATION_TIMESTAMP_HEADER = 'x-federation-timestamp';
/** 签名请求头 */
export const FEDERATION_SIGNATURE_HEADER = 'x-federation-signature';

/** 允许的时间偏差（秒）。超过就算过期，直接拒。 */
export const FEDERATION_REPLAY_WINDOW_SECONDS = 600;
/** 允许的时钟超前（秒）。对端时钟快一点不至于被拒。 */
const FEDERATION_CLOCK_SKEW_SECONDS = 60;

export interface FederationSignatureInput {
  method: string;
  path: string;
  timestamp: string;
  body: string;
}

/** 组装待签串。 */
export function federationSignaturePayload(input: FederationSignatureInput): string {
  const bodyHash = createHash('sha256').update(input.body ?? '', 'utf8').digest('hex');
  return [String(input.method || '').toUpperCase(), String(input.path || ''), String(input.timestamp || ''), bodyHash].join('\n');
}

/**
 * 给请求签名。对端（跑同一套代码的另一个 utterlog 实例）用这个生成签名头。
 *
 * @param secret 共享密钥（站点的 federation_webhook_secret）
 */
export function signFederationRequest(secret: string, input: FederationSignatureInput): string {
  return createHmac('sha256', secret).update(federationSignaturePayload(input), 'utf8').digest('hex');
}

export type FederationSignatureFailure =
  | 'not_configured'
  | 'missing_signature'
  | 'bad_timestamp'
  | 'stale_timestamp'
  | 'mismatch';

export type FederationSignatureResult =
  | { ok: true }
  | { ok: false; reason: FederationSignatureFailure };

export interface FederationSignatureCheck extends FederationSignatureInput {
  signature: string;
  /** 当前时间（Unix 秒） */
  now: number;
}

/**
 * 校验请求签名。
 *
 * 任何一步不通过都返回 ok:false，**不抛异常** —— 调用方决定怎么报错。
 */
export function verifyFederationRequest(secret: string, check: FederationSignatureCheck): FederationSignatureResult {
  if (!secret) return { ok: false, reason: 'not_configured' };

  const signature = String(check.signature || '').trim();
  if (!signature) return { ok: false, reason: 'missing_signature' };

  const timestamp = Number(String(check.timestamp || '').trim());
  if (!Number.isFinite(timestamp) || !Number.isInteger(timestamp)) {
    return { ok: false, reason: 'bad_timestamp' };
  }
  const age = check.now - timestamp;
  if (age > FEDERATION_REPLAY_WINDOW_SECONDS || age < -FEDERATION_CLOCK_SKEW_SECONDS) {
    return { ok: false, reason: 'stale_timestamp' };
  }

  const expected = Buffer.from(signFederationRequest(secret, check), 'utf8');
  const provided = Buffer.from(signature, 'utf8');
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
    return { ok: false, reason: 'mismatch' };
  }
  return { ok: true };
}
