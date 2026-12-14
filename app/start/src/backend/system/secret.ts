import { timingSafeEqual } from 'node:crypto';

/**
 * 共享密钥的常量时间比较。
 *
 * 回调密钥（微信、Telegram 等）都是拿请求头里的值和站点的密钥比。
 * 直接用 `!==` 比的话，比较耗时随第一个不同字符的位置变化 —— 攻击者可以
 * 一个字符一个字符地试，把密钥猜出来。这里统一走常量时间比较。
 */
export function secretMatches(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  // 长度不同直接判不等：timingSafeEqual 要求等长，否则会抛异常。
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}
