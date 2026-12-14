export function siteHostname(input: string): string {
  const raw = String(input || '').trim();
  if (!raw) return '';
  try {
    if (/^https?:\/\//i.test(raw)) return new URL(raw).hostname;
    // split 永远至少返回一个元素，取不到时退回空串（实际不会发生）
    const host = raw.replace(/^\/\//, '').split('/')[0] ?? '';
    return host.split(':')[0] ?? '';
  } catch {
    return '';
  }
}

/** 外链站点 favicon — 使用 favicon.la。 */
export function siteFaviconUrl(input: string): string {
  const hostname = siteHostname(input);
  if (!hostname) return '';
  return `https://favicon.la/${encodeURIComponent(hostname)}`;
}
