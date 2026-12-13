import { createHmac } from 'node:crypto';
import { config } from './config';

/**
 * 日志里的邮箱脱敏。
 *
 * journalctl 是系统级日志：root 可读、会被 logrotate 留档、还可能被运维工具
 * 收集。访客邮箱写进去等于把 PII 散落到日志文件里 —— 评论删了，日志里的
 * 邮箱还在，而且没人想得到去清理它。
 *
 * 所以日志里只留**不可逆的标识**：同一个邮箱永远得到同一个短标识，排障时
 * 还能把同一个人的多条日志串起来，但反推不出原地址。
 *
 * 用 HMAC 而不是裸哈希：裸哈希拿一份常见邮箱列表一撞就还原了，密钥在
 * 服务端，对方拿不到。
 */
export function emailFingerprint(email: string) {
  const value = String(email || '').trim().toLowerCase();
  if (!value) return 'none';
  return createHmac('sha256', config.jwtSecret || 'utterlog-log-redact')
    .update(value)
    .digest('hex')
    .slice(0, 8);
}

/**
 * 把文本里出现的邮箱替换成脱敏标识。
 *
 * 只处理「日志里直接写了收件人」是不够的：发信失败的报错经常把收件人
 * 原样带回来（SMTP 的 550/535 就会），报错本身才是邮箱漏出去的主要途径。
 */
export function redactEmails(text: string) {
  return String(text || '').replace(
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    (match) => `email#${emailFingerprint(match)}`,
  );
}
