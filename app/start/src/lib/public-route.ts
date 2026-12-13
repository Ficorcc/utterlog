import { notFound } from '@tanstack/react-router';
import { publicPageMeta } from './public-meta';
import { preloadPageChunk } from '../components/PublicPage';
import {
  loadStartPublicPage,
  type PublicPageData,
  type PublicPageRequest,
} from '../server/public-pages';

/**
 * 公开页的统一取数入口。
 *
 * `preload` 来自路由 loader 的同名参数（TanStack Router 在预取时置为 true）。
 * 一路透传到服务端，只为了让预取不计入全站浏览量 —— 鼠标划过链接不等于看了
 * 一篇文章。数据本身不受影响，预取拿到的和真实导航拿到的是同一份。
 */
export async function loadPublicPage(request: PublicPageRequest, preload = false) {
  // 取数的同时把这个页面的组件 chunk 也拉下来，两件事并行。
  //
  // 不这么做的话：数据先到、组件还在下载，框架（header/footer）已经渲染
  // 而内容区空着 —— 就是「切页面先出框架再出内容」的由来。router 的
  // defaultPreload: 'intent' 只预取数据，管不到组件代码。
  //
  // 放在 await 之前，不是之后：等 data 回来才知道 kind 就太晚了，而
  // request 里本来就带着 kind。配合 'intent' 预取，鼠标划过链接时
  // 数据和组件会一起开始下载，点下去基本是即时的。
  if ('kind' in request && typeof request.kind === 'string') {
    preloadPageChunk(request.kind);
  }
  const data = await loadStartPublicPage({ data: { ...request, preload } });
  if (data.kind === 'not-found') throw notFound();
  return data;
}

export function publicRouteNumber(value: string, minimum: number, maximum = Number.MAX_SAFE_INTEGER) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) throw notFound();
  return parsed;
}

/* ── SEO：canonical / og / twitter / JSON-LD ─────────────────────────
   这一段是全站唯一的 head 出口（所有公开页的 head() 都调它），所以
   这里补齐一次就是全站补齐一次。之前全站 og / twitter / canonical /
   JSON-LD 一个都没有、meta description 全是空串，搜索引擎拿到的是
   一堆没有上下文的页面。 */

function trimOrigin(value: string) {
  return (value || '').trim().replace(/\/+$/, '');
}

function absoluteUrl(origin: string, path: string) {
  const base = trimOrigin(origin);
  if (!base) return path;
  return base + (path.startsWith('/') ? path : `/${path}`);
}

/** 把「秒级时间戳 / ISO 串 / Date」统一成毫秒时间戳；认不出来返回 null。 */
function toMillis(value: unknown): number | null {
  if (value == null) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime();
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return value > 1e9 && value < 1e10 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return null;
}

/** 按站点时区取「年 / 月 / 日」，和后端生成永久链接时的口径一致。 */
function datePartsInZone(value: unknown, timeZone: string) {
  const millis = toMillis(value);
  if (millis == null) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timeZone || 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(millis));
  const pick = (type: string) => parts.find((part) => part.type === type)?.value || '';
  const year = pick('year');
  if (!year) return null;
  return { year, month: pick('month'), day: pick('day') };
}

/**
 * 文章的规范地址。
 *
 * 模板由后台的「永久链接结构」决定（本站是 /archives/%display_id%），
 * token 词表与 app/shared/permalink.ts 保持一致。
 */
function postPath(post: any, structure: string, timeZone: string) {
  const tpl = (structure || '').trim() || '/posts/%postname%';
  const parts = datePartsInZone(post?.published_at ?? post?.created_at, timeZone);
  const path = tpl
    .replace(/%postname%/g, encodeURIComponent(String(post?.slug || post?.id || '')))
    .replace(/%post_id%/g, String(post?.id ?? ''))
    .replace(/%display_id%/g, String(post?.display_id ?? post?.id ?? ''))
    .replace(/%year%/g, parts?.year || '')
    .replace(/%month%/g, parts?.month || '')
    .replace(/%day%/g, parts?.day || '')
    .replace(/%category%/g, encodeURIComponent(String(post?.category_slug || 'uncategorized')));
  return path.startsWith('/') ? path : `/${path}`;
}

/** 当前页面的规范路径（站内相对路径）。 */
function canonicalPath(data: PublicPageData): string {
  const site = data.site;
  switch (data.kind) {
    case 'home':
      return data.page > 1 ? `/page/${data.page}` : '/';
    case 'post':
      return postPath(data.post, site.permalinkStructure, site.timeZone);
    case 'archives':
      return '/archives';
    case 'categories':
      return '/categories';
    case 'category':
      return `/categories/${encodeURIComponent(String(data.category?.slug || ''))}`;
    case 'tags':
      return '/tags';
    case 'tag':
      return `/tags/${encodeURIComponent(String(data.tag?.slug || ''))}`;
    case 'about':
      return '/about';
    case 'guestbook':
      return '/guestbook';
    case 'coding':
      return '/coding';
    case 'footprints':
      return '/footprints';
    case 'moments':
      return '/moments';
    case 'friends':
      return '/friends';
    case 'client':
      return `/${data.page}`;
    case 'shelf':
      // 好物没有独立页面，它并进了关于页
      return data.shelf === 'goods' ? '/about' : `/${data.shelf}`;
    case 'search': {
      // 搜索结果页的 canonical 指向这一次搜索的真实地址（带查询串），
      // 配合 head 里的 noindex —— 页面本身不参与索引，canonical 只是给
      // 爬虫看的参照，不跟「允许索引」打架。
      const query = String(data.query || '').trim();
      return query ? `/search?q=${encodeURIComponent(query)}` : '/search';
    }
    case 'films':
      return '/films';
    case 'date': {
      const month = data.month ? `/${String(data.month).padStart(2, '0')}` : '';
      const day = data.day ? `/${String(data.day).padStart(2, '0')}` : '';
      return `/date/${data.year}${month}${day}`;
    }
    case 'dashboard':
      return '/dashboard';
    default:
      return '/';
  }
}

/** 页面描述：文章用自己的 SEO/摘要，其余页面用「页面名 · 站点名 · 副标题」。 */
function pageDescription(data: PublicPageData, title: string): string {
  if (data.kind === 'post') {
    const seo = data.post?.seo || {};
    const text = String(seo.description || data.post?.excerpt || '').trim();
    if (text) return text;
  }
  const site = data.site;
  // title 里已经带了「页面名 - 站点名」，再拼一次站点名就成了「荒野菲克 · 荒野菲克」。
  // 这里只用页面名那一段：title 的构成为「页面名 - 站点名」或「站点名 - 副标题」。
  const pageName = title.includes(' - ') ? title.split(' - ')[0].trim() : '';
  const parts = [pageName, site.title];
  if (site.subtitle) parts.push(site.subtitle);
  const joined = parts.filter(Boolean).join(' · ');
  return site.description ? `${joined} —— ${site.description}` : joined;
}

export function publicPageHead(data: PublicPageData | undefined) {
  if (!data || data.kind === 'not-found') return {};
  const meta = publicPageMeta(data);
  const site = data.site;
  const title = meta.title;
  const description = pageDescription(data, title);
  const canonical = absoluteUrl(site.url, canonicalPath(data));
  const ogImage = absoluteUrl(site.url, site.logo);
  const isArticle = data.kind === 'post';

  const metaTags: Record<string, string>[] = [
    { name: 'description', content: description },
    { property: 'og:site_name', content: site.title },
    { property: 'og:type', content: isArticle ? 'article' : 'website' },
    { property: 'og:title', content: title },
    { property: 'og:description', content: description },
    { property: 'og:url', content: canonical },
    { name: 'twitter:card', content: ogImage ? 'summary_large_image' : 'summary' },
    { name: 'twitter:title', content: title },
    { name: 'twitter:description', content: description },
  ];
  if (ogImage) {
    metaTags.push({ property: 'og:image', content: ogImage });
    metaTags.push({ name: 'twitter:image', content: ogImage });
  }
  if (data.kind === 'search') {
    // 搜索结果页不进索引：同一个搜索页能生成无限多个 ?q= 变体，
    // 全部可索引就是无限重复内容（搜索引擎会抓一遍又一遍）。
    // 用 noindex + follow 而不是 nofollow —— 这一页不参与索引，但页面里
    // 的链接仍要能被顺着爬走，否则等于把站内链接也掐断了。
    metaTags.push({ name: 'robots', content: 'noindex, follow' });
  }
  if (isArticle) {
    const published = toMillis((data as any).post?.published_at);
    const modified = toMillis((data as any).post?.updated_at) || published;
    if (published) metaTags.push({ property: 'article:published_time', content: new Date(published).toISOString() });
    if (modified) metaTags.push({ property: 'article:modified_time', content: new Date(modified).toISOString() });
  }

  const jsonLd: Record<string, unknown> = isArticle
    ? {
        '@context': 'https://schema.org',
        '@type': 'BlogPosting',
        headline: String((data as any).post?.title || title),
        description,
        url: canonical,
        mainEntityOfPage: { '@type': 'WebPage', '@id': canonical },
        ...(ogImage ? { image: ogImage } : {}),
        ...(site.title ? { publisher: { '@type': 'Organization', name: site.title } } : {}),
      }
    : {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: title,
        description,
        url: canonical,
        ...(site.title ? { isPartOf: { '@type': 'WebSite', name: site.title, url: absoluteUrl(site.url, '/') } } : {}),
      };

  return {
    // JSON-LD 走 meta 数组里的 'script:ld+json' 条目 —— head 内容解析器
    // 只在 meta 数组里认这个键，放成 head 的顶层键会被忽略。
    // 解析器认它、类型没声明它（TanStack 的 meta 类型只写了 <meta>），
    // 所以这一处只能强转过去。
    meta: [{ title }, ...metaTags, { 'script:ld+json': jsonLd }] as never,
    links: [{ rel: 'canonical', href: canonical }],
  };
}
