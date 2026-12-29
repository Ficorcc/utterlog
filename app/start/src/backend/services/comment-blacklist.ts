import { optionValue } from '../db/options';

/**
 * 评论黑名单。命中即 spam，短路 AI 审核、老访客免审与频率查询。
 *
 * 内置名单是已确认的 SEO 引流机器人：作者名塞关键词、正文伪装成正常感想，
 * 换 IP 和浏览器反复投稿。站长日后追加无需改代码发版 —— 在 `comment_blacklist`
 * 选项里每行写一条，支持 IP、邮箱、`@域名`、网站域名或作者名关键词。
 *
 * 2026-12-30 抽成独立模块：文章评论（`public-comments.ts`）与说说评论
 * （`moments.ts`）共用同一份名单，否则站长在后台加一条黑名单只挡住文章评论，
 * 说说那边照收 —— 之前就是这个口子。
 */
const BLOCKED_IPS = new Set(['180.165.52.240', '139.227.254.106']);
const BLOCKED_EMAILS = new Set(['kelala@htomail.com']);
const BLOCKED_AUTHOR_PATTERNS = ['biotage过柱机'];

/** 把网址或裸域名规范成主机名（去 www.）；IP、含 @ 或不像域名时返回空串。 */
export function siteHostOf(value: string) {
  const raw = value.trim().toLowerCase();
  if (!raw || raw.includes('@') || /\s/.test(raw)) return '';
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  if (!hasScheme && raw.includes(':')) return '';
  try {
    const parsed = new URL(hasScheme ? raw : `http://${raw}`);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (!host.includes('.') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return '';
    return host;
  } catch {
    return '';
  }
}

export async function isBlacklisted(authorName: string, email: string, ip: string, url = '') {
  const norm = (value: string) => value.trim().toLowerCase();
  const ipKey = norm(ip);
  const emailKey = norm(email);
  const authorKey = norm(authorName);
  if (BLOCKED_IPS.has(ipKey)) return true;
  if (BLOCKED_EMAILS.has(emailKey)) return true;
  if (BLOCKED_AUTHOR_PATTERNS.some((word) => authorKey.includes(word))) return true;
  const extra = String(await optionValue('comment_blacklist', ''))
    .split(/[\r\n,;]+/)
    .map(norm)
    .filter(Boolean);
  if (!extra.length) return false;
  const domain = emailKey.split('@')[1] || '';
  const siteHost = siteHostOf(url);
  return extra.some((entry) => {
    if (entry.startsWith('@')) return Boolean(domain) && entry.slice(1) === domain;
    if (entry.includes('@')) return entry === emailKey;
    if (entry === ipKey) return true;
    if (Boolean(authorKey) && authorKey.includes(entry)) return true;
    const host = siteHostOf(entry);
    return Boolean(siteHost && host) && (siteHost === host || siteHost.endsWith(`.${host}`));
  });
}
