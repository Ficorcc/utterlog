import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '../config';

/**
 * 访客标识的签名方案。
 *
 * 访客标识（visitor_id）是浏览器 localStorage 里的 UUID，**客户端自报**。
 * 它本身不是身份凭证：谁报对了都能冒充，拿它直接当「你是老访客」的证据
 * 等于把审核旁路交给任何抄到值的人。
 *
 * 但它确实是「还是那个浏览器」的凭据 —— 所以凡是拿它当证据的地方，都改成
 * 比**签名**而不是比明文：
 *
 *   - 服务端用同一把密钥给访客标识签名（commentOwnerHash）；
 *   - 比对时两边都取签名再比（sameVisitor），明文不参与比较；
 *   - 需要对外展示访客标识时，给的是签名的截断别名（publicVisitorAlias），
 *     外面的人既推不出原值，也没法拿它反过来冒充。
 *
 * 签名密钥与评论归属凭证（见 public-write.ts）同源：同一套 HMAC、同一把
 * 密钥、一套语义。生产上由 assertSecureConfig 保证 JWT_SECRET 非空；开发
 * 与测试没配时用一个**进程级随机值** —— 写死的常量等于把密钥公开给所有
 * 读到源码的人。
 */
const FALLBACK_SECRET = randomBytes(32).toString('hex');

export function visitorSecret() {
  return config.jwtSecret || FALLBACK_SECRET;
}

export function signValue(value: string) {
  return createHmac('sha256', visitorSecret()).update(value).digest('base64url');
}

export function timingSafeEqualString(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** 访客标识的哈希（签名）：凭证里不放 visitor_id 本身。 */
export function commentOwnerHash(visitorId: string) {
  return signValue(`visitor:${visitorId}`);
}

/**
 * 两个访客标识是不是同一个访客：比签名，不比明文。
 *
 * 两边都是同一个浏览器里的同一把 UUID 时，签名一致；外人拿着抄来的 UUID
 * 也算不出同一个访客的签名（除非他拿到的就是同一个 UUID —— 那本来就是他
 * 自己的浏览器）。比对走 timingSafeEqual，不泄露前缀信息。
 */
export function sameVisitor(left: string, right: string) {
  if (!left || !right) return false;
  return timingSafeEqualString(commentOwnerHash(left), commentOwnerHash(right));
}

/**
 * 访客标识的公开别名：同一个访客每次拿到同一个别名，外面的人推不出原值。
 *
 * 公开的「当前在线」面板要用它区分不同访客（列表 key），但访客标识一旦
 * 被当成凭证，就不能再原样外发 —— 那等于把别人的钥匙挂到公网上。
 */
export function publicVisitorAlias(visitorId: string) {
  if (!visitorId) return '';
  return `v_${commentOwnerHash(visitorId).slice(0, 16)}`;
}
