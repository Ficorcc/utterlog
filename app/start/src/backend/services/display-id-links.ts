/**
 * 正文里的站内编号链接跟随编号重排。
 *
 * 编号不是永久不变的：新文章发布、发布日期改动、从 WordPress 同步导入都会触发
 * 重排，后面文章的编号会整体顺移。正文里手写的 /archives/<编号> 如果不跟着改，
 * 就会悄悄指到另一篇文章上（读者看不出异常，只觉得内容串了）。
 *
 * 只认本站的链接 —— 外站同样用 /archives/<数字> 的路径，改了就是改错别人的站点。
 */

/** 存放「历史编号 → 当前编号」的选项名。 */
export const DISPLAY_ID_REMAP_OPTION = 'display_id_remap';

/** 历史编号 → 当前编号。键是旧编号，值是它现在指向的编号。 */
export type DisplayIdRemap = Record<string, number>;

export function parseDisplayIdRemap(raw: string): DisplayIdRemap {
  const result: DisplayIdRemap = {};
  if (!raw) return result;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return result;
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const from = Number(key);
      const to = Number(value);
      if (Number.isInteger(from) && Number.isInteger(to) && from > 0 && to > 0) result[String(from)] = to;
    }
  } catch {
    // 表坏了就当没有映射，链接保持原样（宁可链接旧，也别把正文改坏）。
  }
  return result;
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 把正文里指向本站文章的 /archives/<编号> 换成新编号。
 *
 * 两种写法都认：带本站域名的绝对链接（https://ficor.net/archives/12）与站内
 * 相对路径（/archives/12）。外站的同形路径前面是域名里的字母，会被排除掉。
 */
export function rewriteInternalArchiveLinks(text: string, remap: DisplayIdRemap, siteHost: string) {
  const source = String(text ?? '');
  if (!source) return source;
  const entries = Object.entries(remap).filter(([from, to]) => from !== String(to) && Number(to) > 0);
  if (!entries.length) return source;
  // 长号优先，免得 4 抢先匹配掉 48。
  const alternatives = entries
    .map(([from]) => escapeRegExp(from))
    .sort((a, b) => b.length - a.length)
    .join('|');
  const host = String(siteHost || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/^www\./i, '');
  const apply = (value: string, withHost: boolean) => {
    const pattern = withHost && host
      ? new RegExp(`(?<![A-Za-z0-9._-])(https?:\\/\\/(?:www\\.)?${escapeRegExp(host)})(\\/archives\\/)(${alternatives})(?![0-9])`, 'g')
      : new RegExp(`(?<![A-Za-z0-9._-])(\\/archives\\/)(${alternatives})(?![0-9])`, 'g');
    return value.replace(pattern, (match, ...groups) => {
      const [hostPart, prefix, number] = withHost && host ? groups : ['', ...groups];
      const to = remap[number];
      return to ? `${hostPart}${prefix}${to}` : match;
    });
  };
  // 先改带域名的绝对链接，改完再走相对路径那一遍（相对路径那遍不会碰绝对链接：
  // 它前面一个字符是域名里的字母，会被排除）。
  return apply(apply(source, true), false);
}
