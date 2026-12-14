import { createServerFn } from '@tanstack/react-start';
import { getRequestHeader } from '@tanstack/react-start/server';
import type { ThemeContextData } from '@/lib/theme-context';
import { resolveSiteTimeZone, toDate } from '@/lib/timezone';
import {
  getPostBySlug,
  getOptionsMap,
  listComments,
  listMoments,
  listPosts,
  listPublicContent,
  listPublicFootprints,
  loadHomePageDataDirect,
  resolvePublicPostPath,
  searchPublicPosts,
} from '@backend/public-read';
import { requestIp } from '@backend/request-ip';
import { codingPayload } from '@backend/routes/coding';
import { table } from '@backend/config';
import { many } from '@backend/db/helpers';
import { bumpSiteViewOnRender, type ReadVisitor } from '@backend/services/tracking';
import { guestbookStats, guestbookThread } from '@backend/services/guestbook';
import { listCommentRanking, listFeaturedComments } from '@backend/services/comment-rankings';
import { friendsFeed } from '@backend/services/friends-feed';
import { loadStartThemeContextDirect } from './theme';

export type PublicPageRequest =
  | { kind: 'home'; page?: number }
  | { kind: 'post' | 'film'; slug: string }
  // 本站比上游多出的公共页：guestbook（说说墙）、friends（友链订阅页）、
  // dashboard（站点控制面板）。
  // 'coding' 也一并留着：上游 v3.0.0 把 Coding 页整体下线（路由、抓取接口、
  // 后台面板、五个 coding_* 配置项全撤），本站是否跟着下线由后续统一决定，
  // 先保留 kind 与取数分支（可逆的默认选择）。
  | { kind: 'archives' | 'categories' | 'tags' | 'about' | 'coding' | 'footprints' | 'moments' | 'guestbook' | 'links' | 'feeds' | 'friends' | 'albums' | 'music' | 'dashboard' }
  | { kind: 'category' | 'tag'; slug: string }
  | { kind: 'search'; query?: string }
  | { kind: 'shelf'; shelf: 'movies' | 'books' | 'games' | 'goods' }
  | { kind: 'films'; page?: number; videoType?: string; year?: string; region?: string }
  | { kind: 'date'; year: number; month?: number; day?: number }
  | { kind: 'permalink'; pathname: string };

const staticPageKinds = new Set([
  'archives', 'categories', 'tags', 'about', 'coding', 'footprints',
  'moments', 'guestbook', 'links', 'feeds', 'friends', 'albums', 'music', 'dashboard',
]);
const shelfKinds = new Set(['movies', 'books', 'games', 'goods']);

function requestText(value: unknown, maxLength: number, required = false) {
  if (typeof value !== 'string') {
    if (!required && value == null) return '';
    throw new TypeError('Invalid public page request');
  }
  const text = value.slice(0, maxLength);
  if (required && !text.trim()) throw new TypeError('Invalid public page request');
  return text;
}

function requestInteger(value: unknown, minimum: number, maximum: number, fallback?: number) {
  if (value == null && fallback !== undefined) return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < minimum || number > maximum) {
    throw new TypeError('Invalid public page request');
  }
  return number;
}

/**
 * 校验后的请求，额外带一个 preload 标记。
 *
 * 这个标记只用来决定「算不算一次浏览」，不参与任何取数逻辑，所以客户端能
 * 伪造也无所谓 —— 想刷浏览量直接 curl 更省事。
 */
export type ValidatedPublicPageRequest = PublicPageRequest & { preload?: boolean };

export function validatePublicPageRequest(input: unknown): ValidatedPublicPageRequest {
  const preload = Boolean((input as Record<string, unknown> | null)?.preload);
  return { ...validatePublicPageKind(input), preload };
}

function validatePublicPageKind(input: unknown): PublicPageRequest {
  if (!input || typeof input !== 'object') throw new TypeError('Invalid public page request');
  const value = input as Record<string, unknown>;
  const kind = requestText(value.kind, 32, true);

  if (staticPageKinds.has(kind)) return { kind } as PublicPageRequest;
  if (kind === 'home') return { kind, page: requestInteger(value.page, 1, 100_000, 1) };
  if (kind === 'post' || kind === 'film') return { kind, slug: requestText(value.slug, 500, true) };
  if (kind === 'category' || kind === 'tag') return { kind, slug: requestText(value.slug, 500, true) };
  if (kind === 'search') return { kind, query: requestText(value.query, 200) };
  if (kind === 'shelf') {
    const shelf = requestText(value.shelf, 16, true);
    if (!shelfKinds.has(shelf)) throw new TypeError('Invalid public page request');
    return { kind, shelf: shelf as Extract<PublicPageRequest, { kind: 'shelf' }>['shelf'] };
  }
  if (kind === 'films') {
    return {
      kind,
      page: requestInteger(value.page, 1, 100_000, 1),
      videoType: requestText(value.videoType, 32),
      year: requestText(value.year, 16),
      region: requestText(value.region, 80),
    };
  }
  if (kind === 'date') {
    return {
      kind,
      year: requestInteger(value.year, 1970, 9999),
      month: value.month == null ? undefined : requestInteger(value.month, 1, 12),
      day: value.day == null ? undefined : requestInteger(value.day, 1, 31),
    };
  }
  if (kind === 'permalink') {
    const pathname = requestText(value.pathname, 2048, true);
    if (!pathname.startsWith('/')) throw new TypeError('Invalid public page request');
    return { kind, pathname };
  }
  throw new TypeError('Invalid public page request');
}

const API_WAIT_MS = 1500;

/**
 * 带超时的取数，超时后**真的取消**底层查询。
 *
 * 以前只是 Promise.race：1.5 秒到了就返回兜底值，底层 SQL 还在连接池里
 * 继续跑完 —— 匿名刷页面就能把后台查询堆起来，池子被慢查询占满。
 *
 * 现在多给一个 AbortSignal：超时时会 abort，postgres.js 把取消请求发给
 * 服务端，数据库那边的查询真的停下来（见 db/helpers.ts 的三个封装）。
 *
 * 传进来的可以是 Promise（老写法，取消不了）或工厂函数
 * `() => Promise`（能拿到 signal，查询可取消）。
 */
async function safe<T>(
  input: Promise<T> | ((signal: AbortSignal) => Promise<T>),
  fallback: T,
  ms = API_WAIT_MS,
): Promise<T> {
  const controller = new AbortController();
  let raceTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = typeof input === 'function' ? input(controller.signal) : input;
    return await Promise.race([
      work.catch(() => fallback),
      new Promise<T>((resolve) => {
        raceTimer = setTimeout(() => {
          // 先取消底层查询，再返回兜底值。
          controller.abort();
          resolve(fallback);
        }, ms);
      }),
    ]);
  } finally {
    if (raceTimer) clearTimeout(raceTimer);
  }
}

function dataOf<T>(response: unknown, fallback: T): T {
  if (!response || typeof response !== 'object') return fallback;
  const value = (response as { data?: unknown }).data;
  return value === undefined ? response as T : value as T;
}

/**
 * head() 生成 <title> 需要的最小站点信息。
 *
 * 这里只带 title / subtitle，是因为完整的 ThemeContext 已经由 __root 的
 * loader 提供了。两个 loader 各返回一份 ctx 的话，SSR 会把 menus、
 * categories、tags、archiveStats（含整年 heatmap）、options 整份序列化
 * 两遍 —— 实测文章页 101.6 KB 的 HTML 里有 79.3 KB 是注水脚本，而真实
 * DOM 只有 259 个元素。gzip 能把重复内容压得很小，但浏览器解析这 79 KB
 * 并构建两份对象的开销压不掉，那正是 hydration 卡顿的来源。
 *
 * 客户端组件要用完整 ctx 的，从 __root 的 loaderData 读（见 PublicPage）。
 * head() 拿不到别的路由的 loaderData，所以才在这里留一份最小副本。
 */
export type PublicPageSite = {
  title: string;
  subtitle: string;
  /** 站点根地址，用于拼 canonical 与 og:url。 */
  url: string;
  /** 站点描述，用于给没有自有描述的页面兜底。 */
  description: string;
  /** 站点 logo，作为 og:image 的兜底。 */
  logo: string;
  /** 文章永久链接模板（/archives/%display_id% 这种）。 */
  permalinkStructure: string;
  /** 站点时区，决定 %year%/%month%/%day% 怎么算。 */
  timeZone: string;
};

export type PublicPageBody =
  | { kind: 'not-found'; pathname: string }
  | { kind: 'home'; posts: any[]; page: number; totalPages: number; latestMoment: any | null; recentMoments: any[]; latestComments: any[]; perPage: number }
  | { kind: 'post'; post: any }
  | { kind: 'archives'; posts: any[] }
  | { kind: 'categories' }
  | { kind: 'category'; category: any; posts: any[] }
  | { kind: 'tags' }
  | { kind: 'tag'; tag: any; posts: any[] }
  // 本站把「最近更新 / 好物 / 音乐」一起塞进关于页（见下面的 about 分支），
  // 说说墙另有一个 body；上游 v3.0.0 的 about 只有空壳，这里取本站的。
  | { kind: 'about'; recentPosts: any[]; goodsItems: any[]; musicItems: any[] }
  | { kind: 'guestbook'; postId: number; commentCount: number; commentAuthors: number; lastCommentAt: number }
  | { kind: 'coding'; data: any; timeZone: string }
  | { kind: 'footprints'; rows: any[] }
  | { kind: 'moments'; moments: any[]; tags: string[]; fetchedAt: number }
  | { kind: 'client'; page: 'links' | 'feeds' | 'albums' | 'music'; items?: any[]; friends?: any[]; total?: number; withPosts?: number }
  | { kind: 'friends'; friends: any[]; total: number; withPosts: number }
  | { kind: 'shelf'; shelf: 'movies' | 'books' | 'games' | 'goods'; items: any[] }
  | { kind: 'search'; query: string; results: any[]; mode: string; total: number; timeZone: string }
  | { kind: 'films'; items: any[]; total: number; page: number; perPage: number; totalPages: number; filters: Record<string, string> }
  | { kind: 'date'; posts: any[]; year: number; month?: number; day?: number; timeZone: string }
  | { kind: 'dashboard'; posts: any[]; hotPosts: any[]; moments: any[]; momentTotal: number; comments: any[]; momentComments: any[]; links: any[]; commentRanking: any[]; featuredComments: any[] };

export type PublicPageData = PublicPageBody & { site: PublicPageSite };

function normalizePath(pathname: string) {
  const raw = pathname || '/';
  const pathOnly = raw.split('?')[0] || '/';
  return pathOnly.replace(/\/+$/, '') || '/';
}

function decodePathSegment(value: string) {
  try { return decodeURIComponent(value); } catch { return value; }
}

function normalizeText(input: string, lower = false) {
  let value = input;
  try { value = decodeURIComponent(value); } catch {}
  value = value.normalize('NFC').trim();
  return lower ? value.toLowerCase() : value;
}

function matchBySlugOrName(items: any[], slug: string, lower = false) {
  const needle = normalizeText(slug, lower);
  return items.find((item: any) => (
    normalizeText(String(item?.slug || ''), lower) === needle ||
    normalizeText(String(item?.name || ''), lower) === needle
  ));
}

function momentTags(moments: any[]) {
  const seen = new Set<string>();
  for (const item of moments) {
    const mood = String(item?.mood || '').trim();
    if (mood) seen.add(mood);
    if (seen.size >= 8) break;
  }
  return Array.from(seen);
}

function emptyPostList(page = 1, perPage = 20) {
  return {
    data: [] as any[],
    meta: { total: 0, page, per_page: perPage, total_pages: 1 },
    pagination: { total: 0, page, per_page: perPage, total_pages: 1 },
  };
}

function emptyMomentList(page = 1, perPage = 20) {
  return {
    data: { moments: [] as any[], total: 0 },
    meta: { total: 0, page, per_page: perPage, total_pages: 1 },
    pagination: { total: 0, page, per_page: perPage, total_pages: 1 },
  };
}

function emptyContentList(page = 1, perPage = 20) {
  return {
    data: [] as Record<string, unknown>[],
    meta: { total: 0, page, per_page: perPage, total_pages: 1 },
    pagination: { total: 0, page, per_page: perPage, total_pages: 1 },
  };
}

async function themeCtx() {
  return safe(loadStartThemeContextDirect(), null);
}

async function optionsFallback() {
  return safe(getOptionsMap(), {});
}

function visitorIp() {
  return requestIp(new Request('https://utterlog.local', {
    headers: {
      'eo-client-ip': getRequestHeader('eo-client-ip') || '',
      'true-client-ip': getRequestHeader('true-client-ip') || '',
      'x-forwarded-for': getRequestHeader('x-forwarded-for') || '',
      'x-real-ip': getRequestHeader('x-real-ip') || '',
      'cf-connecting-ip': getRequestHeader('cf-connecting-ip') || '',
    },
  }));
}

// 文章详情页的读取者身份：SSR 拿不到浏览器 localStorage 里的 visitor_id，
// 用 IP + UA 代替。阅读量本身每次加载都 +1，这个身份只用来算独立访客。
// 影视条目不计阅读量，reader 传 null。
function postReader(): ReadVisitor {
  return { ip: visitorIp(), ua: getRequestHeader('user-agent') || '' };
}

async function postBySlug(slug: string, reader: ReadVisitor | null = null) {
  return safe((signal) => getPostBySlug(slug, reader, false, signal), null);
}

async function homeRoute(ctx: ThemeContextData | null, page: number): Promise<PublicPageBody> {
  // 这里原来还并行取了一次访客天气（geoIP + 天气 API），把结果写进 ctx.visitorWeather。
  // 但这个 ctx 只活在本函数内部，返回给客户端的对象里没有 visitorWeather ——
  // 服务端认真取了一遍天气，然后整个丢弃，每个首页白付一次第三方 API 调用。
  // 天气组件（Azure VisitorWeather / ShanYing HeroWeather）自己在客户端取，
  // 所以服务端这次调用直接去掉。
  const home = await safe((signal) => loadHomePageDataDirect(page, signal), null);
  return {
    kind: 'home', posts: home?.posts || [],
    page: home?.page || page,
    totalPages: home?.totalPages || 1,
    latestMoment: home?.latestMoment || null,
    recentMoments: home?.recentMoments || [],
    latestComments: home?.latestComments || [],
    perPage: home?.perPage || 10,
  };
}

async function dashboardRoute(ctx: ThemeContextData | null): Promise<PublicPageBody> {
  // 站点控制面板（对照 WP 原主题 template-parts/dashboard.php）：
  // 最新 9 篇 / 热门 5 篇 / 最近 4 条说说 / 最近 6 条评论 / 最近 6 条说说评论 / 全部友链。
  // 统计、分类、标签、日历（heatmap 已含近一年按天计数）走 ThemeContext，不重复取。
  const options = ctx?.options || await optionsFallback();
  const timeZone = ctx?.timeZone || resolveSiteTimeZone(options);
  const [recentRes, hotRes, momentsRes, commentsRes, linksRes, momentCommentsRes, rankingRes, featuredRes] = await Promise.all([
    safe((signal) => listPosts({ perPage: 9, status: 'publish', fields: 'summary', signal }), emptyPostList(1, 9)),
    safe((signal) => listPosts({ perPage: 5, status: 'publish', orderBy: 'view_count', fields: 'summary', signal }), emptyPostList(1, 5)),
    safe((signal) => listMoments({ perPage: 4, signal }), emptyMomentList(1, 4)),
    safe((signal) => listComments({ perPage: 6, status: 'approved', excludeAdmin: true, signal }), emptyContentList(1, 6)),
    safe((signal) => listPublicContent('links', { perPage: 500, signal }), emptyContentList(1, 500)),
    // 说说评论与文章评论分表存放（moment_comments / comments），所以这里单独查。
    // 只取过审的外来读者评论，和上面的「最近评论」保持同一个口径。
    safe((signal) => many<Record<string, unknown>>(
      `select mc.id, mc.author_name as author, mc.content, mc.created_at, mc.moment_id,
              left(regexp_replace(coalesce(m.content, ''), E'\\s+', ' ', 'g'), 40) as moment_content
       from ${table('moment_comments')} mc
       left join ${table('moments')} m on m.id = mc.moment_id
       where mc.status = 'approved' and coalesce(mc.is_admin, false) = false
       order by mc.created_at desc, mc.id desc
       limit $1`,
      [6],
      signal,
    ).then((rows) => Array.from(rows)), []),
    // 年度评论排行榜 + 年度精选评论榜：两个都是每年 1 月 1 日清零（只取当年数据）。
    safe((signal) => listCommentRanking(timeZone, undefined, signal), { entries: [] as any[] }),
    safe((signal) => listFeaturedComments(timeZone, undefined, signal), { items: [] as any[] }),
  ]);
  const momentBody = dataOf<any>(momentsRes, []);
  const moments = Array.isArray(momentBody) ? momentBody : momentBody.moments || [];
  const rankingBody = dataOf<any>(rankingRes, { entries: [] });
  const featuredBody = dataOf<any>(featuredRes, { items: [] });
  return {
    kind: 'dashboard',
    posts: dataOf<any[]>(recentRes, []),
    hotPosts: dataOf<any[]>(hotRes, []),
    momentTotal: Number((momentsRes as any)?.meta?.total || (momentsRes as any)?.pagination?.total || moments.length),
    moments,
    comments: dataOf<any[]>(commentsRes, []),
    momentComments: dataOf<any[]>(momentCommentsRes, []),
    links: dataOf<any[]>(linksRes, []).filter((link: any) => String(link?.status || 'publish') === 'publish' || link?.status === 1),
    commentRanking: Array.isArray(rankingBody?.entries) ? rankingBody.entries : [],
    featuredComments: Array.isArray(featuredBody?.items) ? featuredBody.items : [],
  };
}

/**
 * 日期归档页的边界（epoch 秒，按站点时区）。
 *
 * 以前这个页面是把最多 500 篇文章全查回来，在 JS 里按年月日筛 ——
 * 每次访问都搬一遍全站文章，筛选完全没下推。
 *
 * 现在边界下推到 SQL（listPosts 的 dateFrom / dateTo）：边界必须按站点
 * 时区算，因为 published_at 存的是站点墙上时间，而 created_at 是 epoch，
 * 两者不在同一个基准上。
 */
function dateRangeBounds(year: number, month?: number, day?: number, timeZone = 'Asia/Shanghai') {
  // 日历运算用 UTC 做（纯日期加减，与时区无关），再把「墙上时间」按站点
  // 时区折算成时刻 —— 与前台 datePartsInTimeZone 的口径一致。
  const startUtc = Date.UTC(year, (month || 1) - 1, day || 1);
  const endUtc = day
    ? Date.UTC(year, (month || 1) - 1, day + 1)
    : month
      ? Date.UTC(year, month, 1)
      : Date.UTC(year + 1, 0, 1);
  const wallClock = (stamp: number) => {
    const d = new Date(stamp);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')} 00:00:00`;
  };
  const from = Math.floor(toDate(wallClock(startUtc), timeZone).getTime() / 1000);
  const to = Math.floor(toDate(wallClock(endUtc), timeZone).getTime() / 1000);
  return { from, to };
}

async function dateRoute(ctx: ThemeContextData | null, year: number, month?: number, day?: number): Promise<PublicPageBody> {
  const options = ctx?.options || await optionsFallback();
  const timeZone = ctx?.timeZone || resolveSiteTimeZone(options);
  const { from, to } = dateRangeBounds(year, month, day, timeZone);
  // 命中条件已经在 SQL 里了，不用再在 JS 里筛一遍。
  const perPage = day != null ? 50 : month != null ? 200 : 500;
  const res = await safe(
    (signal) => listPosts({ perPage, status: 'publish', fields: 'summary', dateFrom: from, dateTo: to, timeZone, signal }),
    emptyPostList(1, perPage),
  );
  const posts = dataOf<any[]>(res, []);
  return { kind: 'date', posts, year, month, day, timeZone };
}

export const loadStartPublicPage = createServerFn({ method: 'GET' })
  .validator(validatePublicPageRequest)
  .handler(async ({ data }): Promise<PublicPageData> => {
    const ctx = await themeCtx();
    // 全站浏览量：真实打开一次公开页 +1，跟文章阅读量同一个口径（刷新也算）。
    // 放在这里而不是中间件，是因为这个 server fn 就是所有公开页的唯一入口，
    // API 请求和静态资源根本走不到，不用再费劲排除。
    //
    // 预取要排除掉：前台开着 defaultPreload='intent'，鼠标划过站内链接就会
    // 跑一遍 loader，也就是跑到这里。不排除的话，用户在首页扫一眼文章列表，
    // 一篇没点也能刷出十几次浏览量 —— 这正是数字虚高的来源。
    if (!data.preload) bumpSiteViewOnRender(getRequestHeader('user-agent') || '');
    const body = await resolvePublicPage(ctx, data);
    // 只带回 head() 需要的字段。完整 ctx 由 __root 的 loader 负责，
    // 这里再返一份的话整个 ThemeContext 会被序列化两遍（详见 PublicPageSite）。
    // head() 要生成 canonical / og / JSON-LD，所以站点地址、描述、logo、
    // 永久链接结构与时区也得带上 —— 全是几十字节的小字段。
    return {
      ...body,
      site: {
        title: ctx?.site.title || 'Utterlog',
        subtitle: ctx?.site.subtitle || '',
        url: ctx?.site.url || '',
        description: ctx?.site.description || '',
        logo: ctx?.site.logo || '',
        permalinkStructure: ctx?.options.permalink_structure || '',
        timeZone: ctx?.timeZone || 'Asia/Shanghai',
      },
    };
  });

async function resolvePublicPage(ctx: ThemeContextData | null, data: PublicPageRequest): Promise<PublicPageBody> {

    if (data.kind === 'home') {
      return homeRoute(ctx, Math.max(1, Number(data.page) || 1));
    }

    if (data.kind === 'post' || data.kind === 'film') {
      const post = await postBySlug(data.slug, data.kind === 'post' ? postReader() : null);
      if (!post) return { kind: 'not-found', pathname: data.kind === 'film' ? `/films/${data.slug}` : `/posts/${data.slug}` };
      return { kind: 'post', post };
    }

    if (data.kind === 'archives') {
      if (!ctx) return { kind: 'not-found', pathname: '/archives' };
      const res = await safe((signal) => listPosts({ perPage: 500, status: 'publish', fields: 'summary', signal }), emptyPostList(1, 500));
      return { kind: 'archives', posts: dataOf<any[]>(res, []) };
    }

    if (data.kind === 'categories') {
      if (!ctx) return { kind: 'not-found', pathname: '/categories' };
      return { kind: 'categories' };
    }
    if (data.kind === 'category') {
      if (!ctx) return { kind: 'not-found', pathname: `/categories/${data.slug}` };
      const category = matchBySlugOrName(ctx.categories, data.slug);
      if (!category) return { kind: 'not-found', pathname: `/categories/${data.slug}` };
      const res = await safe((signal) => listPosts({ perPage: 500, categoryId: category.id, status: 'publish', fields: 'summary', signal }), emptyPostList(1, 500));
      return { kind: 'category', category, posts: dataOf<any[]>(res, []) };
    }

    if (data.kind === 'tags') {
      if (!ctx) return { kind: 'not-found', pathname: '/tags' };
      return { kind: 'tags' };
    }
    if (data.kind === 'tag') {
      if (!ctx) return { kind: 'not-found', pathname: `/tags/${data.slug}` };
      const tag = matchBySlugOrName(ctx.tags, data.slug, true);
      if (!tag) return { kind: 'not-found', pathname: `/tags/${data.slug}` };
      const res = await safe((signal) => listPosts({ perPage: 500, tagId: tag.id, status: 'publish', fields: 'summary', signal }), emptyPostList(1, 500));
      return { kind: 'tag', tag, posts: dataOf<any[]>(res, []) };
    }

    if (data.kind === 'search') {
      const query = String(data.query || '').trim();
      const options = ctx?.options || await optionsFallback();
      const timeZone = ctx?.timeZone || resolveSiteTimeZone(options);
      if (!query) return { kind: 'search', query, results: [], mode: '', total: 0, timeZone };
      const body = await safe((signal) => searchPublicPosts(query, 20, signal), { results: [] as any[], total: 0, mode: 'keyword' });
      const results = body.results || [];
      return { kind: 'search', query, results, mode: body.mode || '', total: body.total || results.length, timeZone };
    }

    if (data.kind === 'about') {
      // 「最近更新」列表：随页面一起下发最新三篇文章，主题的关于页直接渲染。
      // 好物板块（原独立 /goods 页并入关于页）也在此一并下发。
      const [res, goodsRes, musicRes] = await Promise.all([
        safe((signal) => listPosts({ perPage: 3, status: 'publish', fields: 'summary', signal }), emptyPostList(1, 3)),
        safe((signal) => listPublicContent('goods', { perPage: 60, signal }), emptyContentList(1, 60)),
        safe((signal) => listPublicContent('music', { perPage: 60, signal }), emptyContentList(1, 60)),
      ]);
      return {
        kind: 'about',
        recentPosts: dataOf<any[]>(res, []),
        goodsItems: dataOf<any[]>(goodsRes, []),
        musicItems: dataOf<any[]>(musicRes, []),
      };
    }

    if (data.kind === 'guestbook') {
      if (ctx?.options.page_guestbook === 'false') return { kind: 'not-found', pathname: '/guestbook' };
      const thread = await guestbookThread();
      const stats = await safe(guestbookStats(thread.id), { authors: 0, lastAt: 0 });
      return {
        kind: 'guestbook',
        postId: thread.id,
        commentCount: Number(thread.comment_count || 0),
        commentAuthors: stats.authors,
        lastCommentAt: stats.lastAt,
      };
    }

    if (data.kind === 'coding') {
      const coding = await safe(codingPayload(false), {}, 10_000);
      return { kind: 'coding', data: coding, timeZone: ctx?.timeZone || 'UTC' };
    }

    if (data.kind === 'footprints') {
      const footprints = await safe((signal) => listPublicFootprints({ signal }), []);
      return { kind: 'footprints', rows: footprints };
    }

    if (data.kind === 'moments') {
      const res = await safe((signal) => listMoments({ perPage: 50, signal }), emptyMomentList(1, 50));
      const body = dataOf<any>(res, []);
      const moments = Array.isArray(body) ? body : body.moments || [];
      return { kind: 'moments', moments, tags: momentTags(moments), fetchedAt: Date.now() };
    }

    if (data.kind === 'links') {
      const res = await safe((signal) => listPublicContent('links', { perPage: 500, signal }), emptyContentList(1, 500));
      return { kind: 'client', page: 'links', items: dataOf<any[]>(res, []) };
    }
    if (data.kind === 'feeds') {
      // 订阅页。这一页整页都是客户端自己取数渲染的（三套主题视图都在
      // 挂载后调 /api/v1/... 拉条目），SSR 阶段塞进来的分组数据从头到尾
      // 没有消费方 —— 78 个订阅 × 3 条的摘要文本曾占掉整页 93% 的字节，
      // 纯粹是白付的下载。所以这里不再下发它。
      return { kind: 'client', page: 'feeds' };
    }
    if (data.kind === 'friends') {
      // 朋友圈：按订阅源分组的最近动态。数据来自现成的 RSS 订阅体系
      // （友链 rss_url → rss_subscriptions → feed_items），不再另建抓取器。
      const feed = await safe(friendsFeed(), { friends: [], total: 0, withPosts: 0 });
      return { kind: 'friends', friends: feed.friends, total: feed.total, withPosts: feed.withPosts };
    }
    if (data.kind === 'albums') {
      const res = await safe((signal) => listPublicContent('albums', { perPage: 500, signal }), emptyContentList(1, 500));
      return { kind: 'client', page: 'albums', items: dataOf<any[]>(res, []) };
    }
    if (data.kind === 'music') {
      const res = await safe((signal) => listPublicContent('music', { perPage: 100, signal }), emptyContentList(1, 100));
      return { kind: 'client', page: 'music', items: dataOf<any[]>(res, []) };
    }

    if (data.kind === 'shelf') {
      const res = await safe((signal) => listPublicContent(data.shelf, { perPage: 60, signal }), emptyContentList(1, 60));
      return { kind: 'shelf', shelf: data.shelf, items: dataOf<any[]>(res, []) };
    }

    if (data.kind === 'films') {
      const page = Math.max(1, Number(data.page) || 1);
      const perPage = 24;
      const filters = {
        video_type: String(data.videoType || ''),
        year: String(data.year || ''),
        region: String(data.region || ''),
      };
      const res = await safe((signal) => listPosts({
        type: 'video',
        page,
        perPage,
        fields: 'summary',
        videoType: filters.video_type || undefined,
        year: filters.year || undefined,
        region: filters.region || undefined,
        signal,
      }), emptyPostList(page, perPage));
      const items = dataOf<any[]>(res, []);
      const total = (res as any)?.pagination?.total ?? (res as any)?.total ?? items.length;
      return { kind: 'films', items, total, page, perPage, totalPages: Math.max(1, Math.ceil(total / perPage)), filters };
    }

    if (data.kind === 'date') {
      return dateRoute(ctx, data.year, data.month, data.day);
    }

    if (data.kind === 'dashboard') {
      return dashboardRoute(ctx);
    }

    if (data.kind === 'permalink') {
      const pathname = normalizePath(data.pathname);
      const segments = pathname.split('/').filter(Boolean).map(decodePathSegment);
      if (segments.length > 0) {
        const encodedPath = `/${segments.map((item) => encodeURIComponent(item)).join('/')}`;
        const post = await safe((signal) => resolvePublicPostPath(encodedPath, postReader(), signal), null);
        if (post) return { kind: 'post', post };
      }
      return { kind: 'not-found', pathname };
    }

  return { kind: 'not-found', pathname: '/' };
}
