import { parsePermalinkPath } from '@backend/services/permalink';

export function isVisitorPersonalizedPage(_pathname: string) {
  return false;
}

// 公开内容页：对所有匿名访客渲染结果一致，可交给网关短期缓存。
// 访客天气、在线人数和访问统计都在浏览器端单独请求，不再阻塞 SSR。
//
// 这份名单以前漏了三个页面 —— 漏掉的直接后果不是「多渲染一次」，而是
// **响应里根本没有 Cache-Control**：Cloudflare 那边 cache_level=aggressive，
// 又没有任何自定义缓存规则，于是这几页只能吃边缘的默认 TTL（2 小时），
// 跟其它页的 300 秒完全不是一个量级，发了新内容要等两小时才更新。
const PUBLIC_CACHEABLE_EXACT = new Set([
  '/',
  '/about',
  '/moments',
  '/footprints',
  '/albums',
  '/music',
  '/movies',
  '/films',
  '/books',
  '/goods',
  '/games',
  '/links',
  '/feeds',
  '/archives',
  '/categories',
  '/tags',
  '/friends',   // 朋友圈动态：内容来自公开 RSS 订阅，对所有访客一致
  '/coding',    // GitHub 活动页：公开数据，对所有访客一致
  '/dashboard', // 站点控制面板：文章 / 说说 / 评论 / 友链的公开汇总
]);

const PUBLIC_CACHEABLE_PREFIXES = [
  '/page/',
  '/categories/', // 分类归档
  '/tags/', // 标签归档
  '/date/', // 日期归档
  '/films/', // 影视详情（不计阅读量）
];

/**
 * 文章详情页也可以短缓存：阅读量已经移到浏览器 /track 成功上报后记录，
 * 命中 HTML 缓存不会漏计真实访问。
 */
export function isPostDetailPath(pathname: string, permalinkStructure: string) {
  if (!permalinkStructure) return false;
  const path = pathname.replace(/\/+$/, '') || '/';
  if (PUBLIC_CACHEABLE_EXACT.has(path)) return false;
  return parsePermalinkPath(path, permalinkStructure) !== null;
}

export function isPublicCacheablePage(pathname: string, permalinkStructure = '') {
  if (isVisitorPersonalizedPage(pathname)) return false;
  const path = pathname.replace(/\/+$/, '') || '/';
  if (PUBLIC_CACHEABLE_EXACT.has(path)) return true;
  if (isPostDetailPath(path, permalinkStructure)) return true;
  return PUBLIC_CACHEABLE_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}
