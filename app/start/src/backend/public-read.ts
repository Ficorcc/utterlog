import { createHash } from 'node:crypto';
import { table } from './config';
import {
  DETAIL_POST_COLUMNS,
  PUBLIC_EXCERPT_SOURCE,
  PUBLIC_META_COLUMNS,
  PUBLIC_POST_COLUMNS,
  SUMMARY_CATEGORY_FIELDS,
  SUMMARY_EXCERPT_SOURCE,
  SUMMARY_POST_COLUMNS,
  stripMarkdownExcerpt,
  stripSiteOrigin,
  stripSiteOriginList,
} from './public-post-fields';
import { intParam, many, one } from './db/helpers';
import { optionValue } from './db/options';
import { siteAgeDays } from './services/site-age';
import { parsePermalinkPath } from './services/permalink';
import { readOptionMap, siteTimeZone } from './services/options';
import { siteTotalViews } from './services/analytics';
import { friendLinkAvatar, friendLinkIndex, lastPostAtByFeed, matchFriendBadge } from './services/friend-links';
import { emailIdentityHashSql } from './services/comment-rankings';
import { avatarCandidates, siteAvatarUrl } from './services/avatar';
import { bumpPostViewOnRead, type ReadVisitor } from './services/tracking';
import { naiveWallClockString } from './wall-clock';
import { defaultWeatherLocation, fetchVisitorWeather, visitorWeatherLocation, type VisitorWeatherResponse } from './weather';
import { normalizeHttpUrl } from '@shared/safe-url';
import { commentOwnerHash } from './services/visitor-identity';

type MetaType = 'category' | 'tag';
type PublicContentTable = 'albums' | 'books' | 'games' | 'goods' | 'links' | 'movies' | 'music' | 'playlists';

type PublicPostListParams = {
  page?: number;
  perPage?: number;
  status?: string;
  type?: string;
  search?: string;
  category?: string;
  categoryId?: number;
  tag?: string;
  tagId?: number;
  videoType?: string;
  region?: string;
  year?: string;
  genre?: string;
  orderBy?: string;
  order?: string;
  /**
   * 是不是管理员。
   *
   * 调用方必须按 session.role 判定，不能用「有没有登录」代替 —— 只要库里
   * 多一个普通账号，草稿就会对所有登录用户可见。
   */
  authed?: boolean;
  /**
   * 取哪些字段。
   *
   * - `full`（默认）：整行都查，公开 JSON 接口走这条 —— 契约不变。
   * - `summary`：只查列表场景真正会读的列（见 SUMMARY_POST_COLUMNS），
   *   关系也只挂精简过的 categories。SSR 页面（归档页 / 分类页 / 标签页 /
   *   首页 / 控制面板 / 日期归档 / 影视页 / 关于页）走这条。
   */
  fields?: 'full' | 'summary';
  /**
   * 生效时间的下界 / 上界（epoch 秒，左闭右开）。
   *
   * 日期归档页用它把「按年月日过滤」下推到 SQL：以前是把最多 500 篇
   * 文章全查回来在 JS 里筛，等于每次访问都搬一遍全站文章。
   *
   * 边界必须按**站点时区**算 —— published_at 存的是站点墙上时间，
   * created_at 才是真正的 epoch，两者不在同一个基准上比。
   */
  dateFrom?: number;
  dateTo?: number;
  /** 站点时区（用于把墙上时间折算成时刻）。 */
  timeZone?: string;
  /** 超时信号：超时后底层查询会被真正取消。 */
  signal?: AbortSignal;
};

function normalizeOrder(input: string | undefined, fallback: string) {
  const allowed = new Set(['id', 'created_at', 'updated_at', 'published_at', 'display_id', 'view_count', 'comment_count', 'title', 'name', 'order_num', 'sort_order', 'random']);
  return input && allowed.has(input) ? input : fallback;
}

function normalizeDirection(input: string | undefined) {
  return input?.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
}

/**
 * 把 comments.geo 这一列还原成对象。
 *
 * 库里存的格式不统一：有的是正常的 `{"country_code":"cn",…}`，有的被序列化了
 * 两次，长这样 —— `"{\"country_code\":\"cn\",…}"`（最外层多一对引号、内部全是
 * 转义）。对后者 JSON.parse 一次只剥掉外层，拿到的还是字符串，于是前台
 * `comment.geo?.country_code` 取不到值，国旗和城市整块不渲染。
 *
 * 所以这里循环解析，直到拿到对象或解不动为止。限 3 次够用又不会被恶意数据
 * 拖住。
 */
function commentGeoFromRow(value: unknown) {
  if (!value) return null;
  if (typeof value === 'object') return value as Record<string, unknown>;
  let current: unknown = value;
  for (let i = 0; i < 3; i++) {
    if (typeof current !== 'string') break;
    try {
      current = JSON.parse(current);
    } catch {
      return null;
    }
  }
  return current && typeof current === 'object' ? current as Record<string, unknown> : null;
}

/**
 * 按累计评论数换算等级（1-10）。
 *
 * 前台的等级徽章有 10 档配色，这里给出对应的门槛。曲线前密后疏：
 * 前几级容易上去给新访客正反馈，高等级要长期参与才够得着。
 */
const LEVEL_THRESHOLDS = [1, 3, 6, 10, 20, 35, 60, 100, 160, 250];

function levelForCount(count: number) {
  let level = 1;
  for (let i = 0; i < LEVEL_THRESHOLDS.length; i++) {
    if (count >= LEVEL_THRESHOLDS[i]) level = i + 1;
  }
  return level;
}

/**
 * 一次查出这批评论涉及的所有作者的累计评论数，避免每行一次查询。
 *
 * 按邮箱聚合：同一个人可能换过昵称，但邮箱通常稳定；登录用户则按 user_id
 * 归并（他们的邮箱在 users 表里，评论行上可能是空的）。
 */
async function commentCountsByAuthor(rows: Array<Record<string, unknown>>) {
  const emails = [...new Set(rows
    .map((r) => String(r.author_email || '').trim().toLowerCase())
    .filter(Boolean))];
  const userIds = [...new Set(rows
    .map((r) => Number(r.user_id || 0))
    .filter((id) => id > 0))];
  const byEmail = new Map<string, number>();
  const byUser = new Map<number, number>();

  if (emails.length) {
    const counts = await many<{ email: string; n: string }>(
      `select lower(author_email) as email, count(*)::text as n
       from ${table('comments')}
       where status = 'approved' and lower(author_email) = any($1)
       group by lower(author_email)`,
      [emails],
    ).catch(() => []);
    for (const row of counts) byEmail.set(String(row.email), Number(row.n) || 0);
  }
  if (userIds.length) {
    const counts = await many<{ uid: string; n: string }>(
      `select user_id::text as uid, count(*)::text as n
       from ${table('comments')}
       where status = 'approved' and user_id = any($1)
       group by user_id`,
      [userIds],
    ).catch(() => []);
    for (const row of counts) byUser.set(Number(row.uid), Number(row.n) || 0);
  }
  return { byEmail, byUser };
}

/**
 * 匿名访客拿不到的评论字段。
 *
 * 评论列表是 `select c.*` 再整行摊平返回的，等于把 comments 表的每一列都发给了
 * 前台 —— 任何人 curl 一次就能把全站评论者的邮箱和 IP 拖走。这里逐个置空，
 * 而不是改成白名单 select：前台和后台共用同一个查询，白名单会连带影响后台。
 *
 * UA 不在保留名单里：前台要显示的是「系统 · 浏览器」两个短名，服务端解析好
 * 下发 os_name / browser_name 即可，UA 全串（精确到系统版本与设备型号）不该
 * 跟着每一条评论发给每个访客。
 *
 * 同步来源那几列（source_site_uuid / source_type / source_id）是内部溯源信息：
 * 它们标出「这条数据是从哪个源站同步来的」，对外没有任何意义，只会让访客
 * 拿到一份可反查本站同步拓扑的清单。脱敏只对匿名访客生效，登录后（后台评论
 * 管理）原样保留。
 */
const ANONYMOUS_COMMENT_REDACTIONS = {
  author_email: '',
  email: '',
  author_ip: '',
  ip: '',
  client_hints: '',
  visitor_id: '',
  source_site_uuid: '',
  source_type: '',
  source_id: '',
} as const;

/**
 * UA 串 → 「系统 · 浏览器」的短名。
 *
 * 只下发两个短名，不再下发 UA 全串：全串里带着精确到版本的系统与浏览器
 * 型号，等于把评论者用的是什么机器挂在公网上 —— 匿名访客一次请求就能把
 * 全站评论者的机器信息拖走，还白搭 1.5 KB 载荷。
 *
 * 短名要跟前台图标表对得上（见 web/lib/tech-icons.tsx）：Windows 会分
 * 10 / 11，浏览器认 Chrome / Safari / Firefox / Edge。
 */
function shortUserAgent(ua: unknown) {
  const raw = String(ua || '');
  if (!raw) return { os_name: '', browser_name: '' };
  const lower = raw.toLowerCase();
  let os = '';
  if (lower.includes('iphone') || lower.includes('ipad')) os = 'iOS';
  else if (lower.includes('windows')) {
    // Windows 10 与 11 的 UA 完全一样，只能看 build 号。
    const build = raw.match(/Windows NT 10\.0;.*?(\d{5,})/);
    os = build && Number(build[1]) >= 22000 ? 'Windows 11' : 'Windows 10';
  } else if (lower.includes('mac os') || lower.includes('macintosh')) os = 'macOS';
  else if (lower.includes('android')) os = 'Android';
  else if (lower.includes('ubuntu')) os = 'Ubuntu';
  else if (lower.includes('linux')) os = 'Linux';

  const browser = lower.includes('edg/') ? 'Edge'
    : lower.includes('chrome/') ? 'Chrome'
      : lower.includes('safari/') && !lower.includes('chrome/') ? 'Safari'
        : lower.includes('firefox/') ? 'Firefox' : '';

  return { os_name: os, browser_name: browser };
}

function gravatarUrlForEmail(email: string, size = 256) {
  return siteAvatarUrl(email, size);
}

function utterlogAvatarUrlForEmail(email: string) {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return '';
  const hash = createHash('md5').update(normalized).digest('hex');
  return `https://id.utterlog.com/avatar/${hash}`;
}

function sanitizePostForResponse(row: Record<string, unknown>, detail: boolean, timeZone: string) {
  const next = { ...row };
  // PostgreSQL `timestamp without time zone` 存的是站点墙上时间。postgres.js
  // 用 `new Date(x)` 读它（按进程本地时区当成一个时刻），若再按站点时区重排
  // 一次，服务器时区（UTC）和站点时区（Asia/Shanghai）不一致时就会凭空多出
  // 一个时区差 —— 线上正好 +8 小时，发布时间全被推后。这里按墙上时间原样返回。
  if (next.published_at instanceof Date) {
    next.published_at = naiveWallClockString(next.published_at);
  }
  delete next.password;
  // embedding 是给站内语义检索用的 1536 维向量 —— 全站没有任何一处读它，
  // 但它会跟着每个文章对象一路进到响应里（公开接口也会把它吐出去）。
  delete next.embedding;
  next.meta = next.meta || {};
  if (!detail) {
    const aiSummary = String(next.ai_summary || '').trim();
    if (aiSummary) next.excerpt = aiSummary;
    if (!String(next.excerpt || '').trim() && next.content) {
      next.excerpt = stripMarkdownExcerpt(String(next.content || ''), 200);
    }
    delete next.ai_summary;
    delete next.content;
  }
  return next;
}

async function ownerPublicPayload(user: Record<string, unknown> | null) {
  if (!user) return {};
  const email = String(user.email || '');
  const profileAvatar = String(user.avatar || '');
  const utterlogAvatar = String(user.utterlog_avatar || '') || utterlogAvatarUrlForEmail(email);
  const gravatarUrl = gravatarUrlForEmail(email, 256);
  const avatarSource = await optionValue('avatar_source', 'auto');
  const ownerAvatarOption = await optionValue('owner_avatar', '');

  let avatar = '';
  switch (avatarSource) {
    case 'profile':
      avatar = profileAvatar;
      break;
    case 'utterlog':
      avatar = utterlogAvatar;
      break;
    case 'gravatar':
      avatar = gravatarUrl;
      break;
    default:
      avatar = profileAvatar || utterlogAvatar || gravatarUrl || ownerAvatarOption;
  }

  return {
    id: user.id,
    username: user.username,
    email: user.email,
    nickname: user.nickname,
    bio: user.bio,
    role: user.role,
    url: user.url || '',
    avatar: avatar || null,
    gravatar_url: gravatarUrl,
    utterlog_avatar: utterlogAvatar,
  };
}

/**
 * 给文章挂上分类与标签。
 *
 * `slim` 模式（列表场景）只挂分类，且只挂前端真会读的几列
 * （id / name / slug / icon / type）；标签一个都不挂 —— 全站只有文章详情页读
 * post.tags，列表页不读，而全站 243 个唯一标签在归档页里被重复序列化了
 * 568 行。
 */
async function attachPostRelations(rows: Record<string, unknown>[], detail = false, slim = false, authed = false) {
  const timeZone = await siteTimeZone();
  const ids = rows.map((row) => Number(row.id)).filter((id) => Number.isFinite(id));
  if (ids.length === 0) return rows.map((row) => sanitizePostForResponse(row, detail, timeZone));
  const metas = await many<Record<string, unknown> & { post_id: number }>(
    slim
      ? `select r.post_id, ${SUMMARY_CATEGORY_FIELDS.join(', ')}
         from ${table('relationships')} r
         join ${table('metas')} m on m.id = r.meta_id
         where r.post_id = any($1::int[]) and m.type = 'category'
         order by m.name`
      : `select r.post_id, m.*
         from ${table('relationships')} r
         join ${table('metas')} m on m.id = r.meta_id
         where r.post_id = any($1::int[]) and m.type in ('category', 'tag')
         order by m.type, m.name`,
    [ids],
  ).catch(() => []);
  const byPost = new Map<number, { categories: Record<string, unknown>[]; tags: Record<string, unknown>[] }>();
  for (const meta of metas) {
    const postId = Number(meta.post_id);
    if (!byPost.has(postId)) byPost.set(postId, { categories: [], tags: [] });
    const target = meta.type === 'category' ? byPost.get(postId)!.categories : byPost.get(postId)!.tags;
    const { post_id: _postId, ...clean } = meta;
    // 分类 / 标签行同样带同步来源标识（metas 表也有那三列）——匿名访客看不到。
    target.push(stripSiteOrigin(clean, authed));
  }
  return rows.map((row) => {
    const rel = byPost.get(Number(row.id)) || { categories: [], tags: [] };
    const merged = slim
      ? { ...row, meta: row.meta || {}, categories: rel.categories }
      : { ...row, meta: row.meta || {}, categories: rel.categories, tags: rel.tags };
    return sanitizePostForResponse(merged, detail, timeZone);
  });
}

export async function getOptionsMap() {
  return readOptionMap(false);
}

export async function getVisitorWeather(ip: string): Promise<VisitorWeatherResponse> {
  const readOption = (name: string, fallback = '') => optionValue(name, fallback);
  let { location, fallback } = await visitorWeatherLocation(ip, readOption);
  let data = await fetchVisitorWeather(location, readOption).catch(() => null);
  if (!data && location.source !== 'default') {
    location = await defaultWeatherLocation(readOption);
    fallback = true;
    data = await fetchVisitorWeather(location, readOption).catch(() => null);
  }
  if (!data) {
    data = {
      ...(await defaultWeatherLocation(readOption)),
      temperature: null,
      apparent_temperature: null,
      humidity: null,
      weather_code: null,
      is_day: true,
      wind_speed: null,
      timezone: '',
      time: '',
      fallback: true,
      stale: true,
    };
  }
  data.fallback = data.fallback || fallback;
  return data;
}

export async function getOwnerPublic() {
  const user = await one<Record<string, unknown>>(
    `select id, username, email, nickname, avatar, bio, url, role, utterlog_avatar
     from ${table('users')} where role = 'admin' order by id asc limit 1`,
  ).catch(() => null);
  return ownerPublicPayload(user);
}

/**
 * 取分类 / 标签（匿名口径）。
 *
 * 传了 fields 就按那几列取 —— 主题上下文走这条。
 * 不传 fields 时走公开列白名单（PUBLIC_META_COLUMNS）：分类标签接口以前
 * 整行 15 列直出，实测 248 条标签 = 61,672 字节，其中一半是 null。
 * 管理员要整行（后台的分类标签管理要看得见 SEO 字段与同步来源标识），
 * 走 listMetasForAdmin。
 */
export async function listMetas(type: MetaType, includeEmpty = false, fields?: readonly string[]) {
  // 列名来自代码里的常量，不是用户输入；这里再挡一道，避免以后有人把
  // 外部字符串拼进来。
  const safeFields = fields?.filter((field) => /^[a-z_][a-z0-9_]*$/.test(field)) ?? [];
  if (fields && safeFields.length !== fields.length) return [];
  if (!safeFields.length) {
    // 不给字段白名单时也别再整行直出：metas 表里带着同步来源标识与 SEO 字段，
    // 公开路径下没人读它们。
    const where = includeEmpty ? 'type = $1' : 'type = $1 and count > 0';
    return many<Record<string, unknown>>(
      `select ${PUBLIC_META_COLUMNS.join(', ')} from ${table('metas')} where ${where} order by order_num asc, count desc, name asc`,
      [type],
    ).catch(() => []);
  }
  const columns = safeFields.map((field) => `m.${field}`).join(', ');
  const where = includeEmpty ? 'm.type = $1' : 'm.type = $1 and m.count > 0';
  return many<Record<string, unknown>>(
    `select ${columns} from ${table('metas')} m where ${where}
     order by m.order_num asc, m.count desc, m.name asc`,
    [type],
  ).catch(() => []);
}

/**
 * 管理员口径的分类 / 标签：整行返回。
 *
 * 后台的分类标签管理要看 SEO 字段与同步来源标识（排查同步来源要用），
 * 所以管理员这条路不裁列。
 */
export async function listMetasForAdmin(type: MetaType, includeEmpty = false) {
  const where = includeEmpty ? 'type = $1' : 'type = $1 and count > 0';
  return many<Record<string, unknown>>(
    `select * from ${table('metas')} where ${where} order by order_num asc, count desc, name asc`,
    [type],
  ).catch(() => []);
}

export async function archiveStatsPayload() {
  const [posts, comments, words, firstPost, totalViews, heatmap, archives, siteSince, timeZone] = await Promise.all([
    one<{ count: string }>(
      // 文章数只算 type='post' 的文章；留言板线程（type='guestbook'）单独计数，
      // 既不进文章数，也不占文章编号（它的 display_id 恒为 0）。
      `select count(*)::text as count from ${table('posts')} where status = 'publish' and type = 'post'`,
    ).catch(() => null),
    one<{ count: string }>(
      `select count(*)::text as count from ${table('comments')} where status = 'approved'`,
    ).catch(() => null),
    one<{ total: string }>(
      `select coalesce(sum(coalesce(word_count,0)),0)::text as total
       from ${table('posts')} where status = 'publish' and type = 'post'`,
    ).catch(() => null),
    one<{ first_at: string }>(
      `select coalesce(min(extract(epoch from coalesce(published_at, to_timestamp(created_at)))::bigint), 0)::text as first_at
       from ${table('posts')} where status = 'publish' and type = 'post'`,
    ).catch(() => null),
    siteTotalViews(),
    many<{ date: string; count: number }>(
      `select to_char(coalesce(published_at, to_timestamp(created_at)), 'YYYY-MM-DD') as date,
              count(*)::int as count
       from ${table('posts')}
       where status = 'publish' and type = 'post'
         and coalesce(published_at, to_timestamp(created_at)) >= now() - interval '1 year'
       group by date
       order by date asc`,
    ).catch(() => []),
    many<{ year: number; month: number; count: number }>(
      `select extract(year from coalesce(published_at, to_timestamp(created_at)))::int as year,
              extract(month from coalesce(published_at, to_timestamp(created_at)))::int as month,
              count(*)::int as count
       from ${table('posts')}
       where status = 'publish' and type = 'post'
       group by year, month
       order by year desc, month desc`,
    ).catch(() => []),
    optionValue('site_since', ''),
    siteTimeZone(),
  ]);
  // 建站天数优先取后台「建站时间」，留空才退回最早已发布文章；
  // 统一按站点时区自然日含首尾计天，详见 services/site-age.ts。
  const firstAt = Number(firstPost?.first_at || 0);
  const days = siteAgeDays({ since: siteSince, firstPostAt: firstAt, timeZone });
  return {
    post_count: Number(posts?.count || 0),
    comment_count: Number(comments?.count || 0),
    word_count: Number(words?.total || 0),
    days,
    total_views: totalViews,
    heatmap,
    archives,
  };
}

export async function listPosts(params: PublicPostListParams = {}) {
  const page = Math.max(1, params.page || 1);
  const perPage = Math.min(500, Math.max(1, params.perPage || 20));
  const offset = (page - 1) * perPage;
  const typ = params.type || 'post';
  const status = params.authed ? params.status : (params.status || 'publish');
  const where: string[] = ['p.type = $1'];
  const joins: string[] = [];
  const queryParams: unknown[] = [typ];
  if (status) {
    queryParams.push(status);
    where.push(`p.status = $${queryParams.length}`);
  }
  if (params.search) {
    // 搜索词先占一个参数位（值稍后按「全文索引 / 子串匹配」两种写法替换），
    // 两种写法的参数个数一致，占位符编号也就一致。
    queryParams.push('');
  }
  const searchParamIndex = params.search ? queryParams.length : 0;
  if (params.dateFrom != null || params.dateTo != null) {
    // 生效时刻：published_at 是站点墙上时间，要按站点时区折算成时刻；
    // 没有 published_at 时回落到 created_at（它本来就是 epoch）。
    queryParams.push(params.timeZone || 'Asia/Shanghai');
    const timeZoneParam = `$${queryParams.length}`;
    const effectiveAt = `case when p.published_at is not null
      then extract(epoch from (p.published_at at time zone ${timeZoneParam}))
      else p.created_at end`;
    if (params.dateFrom != null) {
      queryParams.push(params.dateFrom);
      where.push(`${effectiveAt} >= $${queryParams.length}`);
    }
    if (params.dateTo != null) {
      queryParams.push(params.dateTo);
      where.push(`${effectiveAt} < $${queryParams.length}`);
    }
  }
  const categoryId = intParam(params.categoryId == null ? undefined : String(params.categoryId));
  if (params.category || categoryId > 0) {
    joins.push(`join ${table('relationships')} cr on cr.post_id = p.id join ${table('metas')} cm on cm.id = cr.meta_id and cm.type = 'category'`);
    if (categoryId > 0) {
      queryParams.push(categoryId);
      where.push(`cm.id = $${queryParams.length}`);
    } else {
      queryParams.push(params.category);
      where.push(`cm.slug = $${queryParams.length}`);
    }
  }
  const tagId = intParam(params.tagId == null ? undefined : String(params.tagId));
  if (params.tag || tagId > 0) {
    joins.push(`join ${table('relationships')} tr on tr.post_id = p.id join ${table('metas')} tm on tm.id = tr.meta_id and tm.type = 'tag'`);
    if (tagId > 0) {
      queryParams.push(tagId);
      where.push(`tm.id = $${queryParams.length}`);
    } else {
      queryParams.push(params.tag);
      where.push(`tm.slug = $${queryParams.length}`);
    }
  }
  for (const [value, metaKey] of [[params.videoType, 'video_type'], [params.region, 'region'], [params.year, 'year']] as const) {
    if (value) {
      queryParams.push(value);
      where.push(`p.meta->>'${metaKey}' = $${queryParams.length}`);
    }
  }
  if (params.genre) {
    queryParams.push(JSON.stringify([params.genre]));
    where.push(`p.meta->'genres' @> $${queryParams.length}::jsonb`);
  }
  const orderBy = normalizeOrder(params.orderBy, 'published_at');
  const direction = normalizeDirection(params.order);
  const orderExpr = orderBy === 'random'
    ? 'random()'
    : orderBy === 'published_at'
      ? 'coalesce(p.published_at, to_timestamp(p.created_at))'
      : orderBy === 'display_id'
        // 编号 = 发布顺序序号；草稿还没有编号（0），排到最后去。
        ? 'case when coalesce(p.display_id, 0) = 0 then 1 else 0 end asc, coalesce(p.display_id, 0)'
        : `p.${orderBy}`;
  const joinSql = joins.length ? ` ${joins.join(' ')}` : '';
  const summary = params.fields === 'summary';
  // 匿名访客走字段白名单：公开接口不该整行返回（同步来源标识就是这么漏出去的）。
  // 管理员继续拿整行 —— 后台要看得见同步来源与全部内部字段。
  const columns = summary
    ? `${SUMMARY_POST_COLUMNS}, ${SUMMARY_EXCERPT_SOURCE}`
    : params.authed
      ? 'p.*'
      : `${PUBLIC_POST_COLUMNS}, ${PUBLIC_EXCERPT_SOURCE}`;

  /**
   * 搜索的两种写法。
   *
   * 第一种走全文索引（idx_posts_search：to_tsvector('simple', title || ' ' ||
   * coalesce(content,''))）—— 表达式必须与索引定义逐字一致，否则 Postgres
   * 认不出来，索引就白建了。第二种是子串匹配（ilike 前导通配符），中文
   * 短词只能靠它（'simple' 分词把一整串汉字当成一个词元）。
   *
   * 先走索引、查不到再退回子串：绝大多数搜索命中的是标题/正文里的词，
   * 那条路是索引扫描；中文短词落到第二条路，行为与以前一致。
   */
  const searchVariants = params.search
    ? [
      {
        predicate: `to_tsvector('simple', p.title || ' ' || coalesce(p.content,'')) @@ websearch_to_tsquery('simple', $${searchParamIndex})`,
        value: params.search,
      },
      {
        predicate: `(p.title ilike $${searchParamIndex} or coalesce(p.excerpt,'') ilike $${searchParamIndex} or coalesce(p.content,'') ilike $${searchParamIndex})`,
        value: `%${params.search}%`,
      },
    ]
    : [{ predicate: '', value: '' }];

  const runQuery = async (variant: { predicate: string; value: string }) => {
    if (searchParamIndex) queryParams[searchParamIndex - 1] = variant.value;
    const parts = variant.predicate ? [...where, variant.predicate] : where;
    const whereSql = parts.length ? `where ${parts.join(' and ')}` : '';
    const total = await one<{ count: string }>(
      `select count(*)::text as count from ${table('posts')} p${joinSql} ${whereSql}`,
      queryParams,
      params.signal,
    ).catch(() => null);
    const rows = await many<Record<string, unknown>>(
      `select ${columns} from ${table('posts')} p${joinSql} ${whereSql}
       order by ${orderExpr} ${orderBy === 'random' ? '' : direction}, p.id ${direction}
       limit $${queryParams.length + 1} offset $${queryParams.length + 2}`,
      [...queryParams, perPage, offset],
      params.signal,
    ).catch(() => []);
    return { total: Number(total?.count || 0), rows };
  };

  let result = await runQuery(searchVariants[0]);
  if (result.total === 0 && searchVariants.length > 1) {
    result = await runQuery(searchVariants[1]);
  }
  const count = result.total;
  return {
    data: await attachPostRelations(result.rows, false, summary, Boolean(params.authed)),
    meta: { total: count, page, per_page: perPage, total_pages: Math.max(1, Math.ceil(count / perPage)) },
    pagination: { total: count, page, per_page: perPage, total_pages: Math.max(1, Math.ceil(count / perPage)) },
  };
}

async function postFootprints(postId: number) {
  const rows = await many<Record<string, unknown>>(
    `select pf.id, pf.post_id, coalesce(pf.place_id,0) as place_id, pf.route_id, pf.visited_at, pf.route_order,
            coalesce(pf.keywords,'') as keywords, coalesce(pf.note,'') as note,
            pf.created_at, pf.updated_at,
            coalesce(fp.country_name,'') as country_name, coalesce(fp.country_code,'') as country_code,
            coalesce(fp.city_name,'') as city_name, fp.latitude, fp.longitude,
            coalesce(fp.cover_url,'') as cover_url, coalesce(fp.visit_count,0) as visit_count,
            coalesce(fr.name,'') as route_name, coalesce(fr.slug,'') as route_slug
     from ${table('post_footprints')} pf
     left join ${table('footprint_places')} fp on fp.id = pf.place_id
     left join ${table('footprint_routes')} fr on fr.id = pf.route_id
     where pf.post_id = $1
     order by coalesce(nullif(pf.route_order, 0), 2147483647), pf.visited_at desc, pf.id asc`,
    [postId],
  ).catch(() => []);
  return rows.map((row) => ({
    id: row.id,
    post_id: row.post_id,
    place_id: row.place_id,
    route_id: row.route_id,
    visited_at: row.visited_at,
    route_order: row.route_order,
    keywords: row.keywords,
    note: row.note,
    created_at: row.created_at,
    updated_at: row.updated_at,
    place: Number(row.place_id || 0) > 0 ? {
      id: row.place_id,
      country_name: row.country_name,
      country_code: row.country_code,
      city_name: row.city_name,
      latitude: row.latitude,
      longitude: row.longitude,
      cover_url: row.cover_url,
      visit_count: row.visit_count,
    } : undefined,
    route: Number(row.route_id || 0) > 0 ? { id: row.route_id, name: row.route_name, slug: row.route_slug } : undefined,
  }));
}

function footprintCountriesFrom(footprints: Record<string, any>[]) {
  const seen = new Set<string>();
  const countries: { code: string; name: string }[] = [];
  for (const footprint of footprints) {
    const place = footprint.place || {};
    const code = String(place.country_code || '').trim().toUpperCase();
    const name = String(place.country_name || '').trim();
    const key = code || name.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    countries.push({ code, name });
  }
  return countries;
}

/**
 * 取一篇文章。
 *
 * `authed` 现在表示「是不是管理员」：草稿、未发布的内容只对管理员可见。
 *
 * 详情页的列是**显式列清单**（DETAIL_POST_COLUMNS），不是 `select *`：
 * 整行里带着 embedding（1536 维向量）、ai_questions、seo_* 这些详情页
 * 一处都不读的列。生产库里 embedding 目前非空行数是 0，所以当下没有
 * 实际开销，但 AI 功能一启用，每篇详情就会白白多传十几 KB 的浮点数组。
 * 管理员那条路仍然走整行（后台要看得见全部内部字段）。
 */
async function getPostBy(column: 'id' | 'display_id' | 'slug', value: string | number, reader: ReadVisitor | null = null, postOnly = false, authed = false, signal?: AbortSignal) {
  const typeSql = postOnly ? ` and p.type = 'post'` : '';
  const statusSql = authed ? '' : ` and p.status = 'publish'`;
  const columns = authed ? 'p.*' : DETAIL_POST_COLUMNS.join(', ');
  const post = await one<Record<string, unknown>>(
    `select ${columns} from ${table('posts')} p where p.${column} = $1${statusSql}${typeSql} limit 1`,
    [value],
    signal,
  ).catch(() => null);
  if (!post || post.type === 'guestbook' || (!authed && post.status !== 'publish')) return null;
  // 上游 v3.0.0：阅读量在读取的同一请求里 +1，并把 +1 后的值返回给 SSR 渲染，
  // 所以页面上的数字就是这次访问之后的值。
  // 注意：本站 services/tracking.ts 里的 bumpPostViewOnRead 目前是返回 false
  // 的空壳（「读取不计阅读量」），所以这里实际仍是空操作；一旦那边换回真实
  // 实现，这条路径自动生效。
  if (reader && post.status === 'publish' && post.type === 'post' && await bumpPostViewOnRead(Number(post.id), reader)) {
    post.view_count = Number(post.view_count || 0) + 1;
  }
  const metas = await many<Record<string, unknown>>(
    `select m.* from ${table('relationships')} r join ${table('metas')} m on m.id = r.meta_id where r.post_id = $1 order by m.type, m.name`,
    [post.id],
    signal,
  ).catch(() => []);
  const episodes = await many<Record<string, unknown>>(
    `select * from ${table('post_episodes')} where post_id = $1 order by sort_order asc, episode_no asc, id asc`,
    [post.id],
    signal,
  ).catch(() => []);
  const footprints = await postFootprints(Number(post.id));
  const authorUser = post.author_id
    ? await one<Record<string, unknown>>(
      `select id, username, email, nickname, avatar, bio, url, role, utterlog_avatar from ${table('users')} where id = $1`,
      [post.author_id],
      signal,
    ).catch(() => null)
    : null;
  return sanitizePostForResponse({
    ...stripSiteOrigin(post, authed),
    meta: post.meta || {},
    categories: stripSiteOriginList(metas.filter((m) => m.type === 'category'), authed),
    tags: stripSiteOriginList(metas.filter((m) => m.type === 'tag'), authed),
    footprints,
    footprint_countries: footprintCountriesFrom(footprints),
    episodes,
    author: authorUser ? await ownerPublicPayload(authorUser) : null,
  }, true, await siteTimeZone());
}

export async function getPostBySlug(slug: string, reader: ReadVisitor | null = null, authed = false, signal?: AbortSignal) {
  return getPostBy('slug', slug, reader, false, authed, signal);
}

export async function getPostById(id: number, reader: ReadVisitor | null = null, authed = false, signal?: AbortSignal) {
  return getPostBy('id', id, reader, false, authed, signal);
}

export async function getPostByDisplayId(displayId: number, reader: ReadVisitor | null = null, authed = false, signal?: AbortSignal) {
  return getPostBy('display_id', displayId, reader, true, authed, signal);
}

export async function listPostEpisodes(postId: number, authed = false) {
  const post = await one<{ status: string }>(`select status from ${table('posts')} where id = $1`, [postId]).catch(() => null);
  if (!post || (!authed && post.status !== 'publish')) return null;
  const episodes = await many<Record<string, unknown>>(
    `select * from ${table('post_episodes')} where post_id = $1 order by sort_order asc, episode_no asc, id asc`, [postId],
  ).catch(() => []);
  return { episodes, total: episodes.length };
}

// 年度报告：把一年的写作、互动与足迹聚合成分页面的数据。
// 全部按站点时区的「墙上时间」归年：文章用发布时间，评论/说说/足迹
// 用各自的创建时间。
export async function getAnnualReport(year: number) {
  if (!Number.isInteger(year) || year < 2000 || year > new Date().getUTCFullYear() + 1) return null;
  const timeZone = await siteTimeZone();
  const adminNames = (await many<Record<string, unknown>>(
    `select coalesce(nullif(nickname, ''), username) as name
     from ${table('users')} where role = 'admin'`,
  ).catch(() => [])).map((row) => String(row.name || '').trim()).filter(Boolean);

  const posts = await many<Record<string, unknown>>(
    `select id, title, slug, display_id, view_count, comment_count, word_count,
            coalesce(published_at, to_timestamp(created_at)::timestamp) as published_at,
            extract(month from coalesce(published_at, to_timestamp(created_at)::timestamp)) as month_num
     from ${table('posts')}
     where status = 'publish' and type = 'post'
       and extract(year from coalesce(published_at, to_timestamp(created_at)::timestamp)) = $1
     order by coalesce(published_at, to_timestamp(created_at)::timestamp) asc`,
    [year],
  ).catch(() => []);

  const monthly = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, count: 0 }));
  let words = 0;
  let views = 0;
  let commentsOnPosts = 0;
  for (const post of posts) {
    const m = Number(post.month_num);
    if (m >= 1 && m <= 12) monthly[m - 1].count += 1;
    words += Number(post.word_count) || 0;
    views += Number(post.view_count) || 0;
    commentsOnPosts += Number(post.comment_count) || 0;
  }
  const top = [...posts]
    .sort((a, b) => Number(b.view_count) - Number(a.view_count))
    .slice(0, 10)
    .map((row) => sanitizePostForResponse(row, false, timeZone));

  const commentCount = Number((await one<Record<string, unknown>>(
    `select count(*) as c from ${table('comments')}
     where status = 'approved' and extract(year from to_timestamp(created_at)) = $1`,
    [year],
  ).catch(() => ({ c: 0 })))?.c) || 0;

  const excludeAdmin = adminNames.length ? `and author_name <> all($2)` : '';
  const topCommenters = await many<Record<string, unknown>>(
    `select author_name, count(*) as c
     from ${table('comments')}
     where status = 'approved' and extract(year from to_timestamp(created_at)) = $1
       and coalesce(author_name, '') <> '' ${excludeAdmin}
     group by author_name order by c desc, author_name limit 10`,
    adminNames.length ? [year, adminNames] : [year],
  ).catch(() => []);

  const momentsCount = Number((await one<Record<string, unknown>>(
    `select count(*) as c from ${table('moments')}
     where extract(year from to_timestamp(created_at)) = $1`,
    [year],
  ).catch(() => ({ c: 0 })))?.c) || 0;

  const places = await many<Record<string, unknown>>(
    `select city_name, country_name, count(*) as c
     from ${table('footprint_places')}
     where extract(year from to_timestamp(created_at)) = $1
       and coalesce(city_name, '') <> ''
     group by city_name, country_name
     order by c desc, city_name limit 12`,
    [year],
  ).catch(() => []);

  return {
    year,
    posts: { count: posts.length, words, views, monthly, top },
    comments: {
      count: commentCount,
      topCommenters: topCommenters.map((row) => ({ name: String(row.author_name), count: Number(row.c) })),
    },
    moments: momentsCount,
    places: places.map((row) => ({ city: String(row.city_name), country: String(row.country_name || ''), count: Number(row.c) })),
  };
}

// 「往年今天」：与文章同月同日发布的历史文章（按站点时区的墙上时间
// 匹配周年，排除当年与目标文章自身）。
export async function getOnThisDayPosts(postId: number, limit = 4) {
  if (!Number.isFinite(postId)) return { date: '', posts: [] };
  const timeZone = await siteTimeZone();
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
  const [todayYear, todayMonth, todayDay] = today.split('-').map((v) => Number(v));
  if (!todayMonth || !todayDay) return { date: today, posts: [] };
  const rows = await many<Record<string, unknown>>(
    `select id, title, slug, display_id, cover_url, excerpt, published_at, created_at
     from ${table('posts')}
     where status = 'publish' and type = 'post' and id <> $1
       and extract(month from coalesce(published_at, to_timestamp(created_at)::timestamp)) = $2
       and extract(day from coalesce(published_at, to_timestamp(created_at)::timestamp)) = $3
       and extract(year from coalesce(published_at, to_timestamp(created_at)::timestamp)) < $4
     order by coalesce(published_at, to_timestamp(created_at)::timestamp) desc, id desc
     limit $5`,
    [postId, todayMonth, todayDay, todayYear, Math.min(Math.max(limit, 1), 10)],
  ).catch(() => []);
  return {
    date: today,
    posts: rows.map((row) => sanitizePostForResponse(row, false, timeZone)),
  };
}

export async function getPostNavigation(postId: number) {
  // 邻居怎么挑：按 (发布时间, 主键) 排，取紧挨着当前文章的前一篇与后一篇。
  //
  // **基准时间必须在库里比，不能取出来再传回去。**
  //
  // published_at 是 timestamp without time zone（站点墙上时间）。postgres.js
  // 读它时会当成一个时刻（进程时区，线上是 Asia/Shanghai），再当参数传回
  // PostgreSQL 时又按会话时区（线上是 Etc/UTC）折算 —— 一来一回少了 8 小时。
  // 基准于是比真实发布时间早了 8 小时，跟它同一分钟内发布的上一篇被当成
  // 「更晚」而排除掉：上一篇直接跨过一篇，下一篇反而跳回那一篇。
  // 线上实测：70 篇文章里有 3 篇的上下篇各差一位，点进去是邻居的邻居。
  //
  // 所以整个比较放在一条 SQL 里做：CTE 里取当前文章的基准时间，两侧都用
  // 同一个表达式排序和比较，主键作第二排序位（同一时刻发布的两篇不互相吞掉）。
  //
  // display_id 也必须查出来：前端拿这个对象拼永久链接（buildPermalink 的
  // %display_id% token），少了它就退回用数据库主键 —— 主键跟编号不是一回事
  // （草稿占负数号、留言板占 0、迁移时重排过），拼出来的链接会指向别的文章。
  // 本站永久链接是 /archives/%display_id%，70 篇文章里只有 34 篇的主键刚好
  // 等于编号，其余的都会跳错。
  const pivotCte = `with cur as (
      select id, coalesce(published_at, to_timestamp(created_at)::timestamp) as pivot
        from ${table('posts')} where id = $1 and status = 'publish' and type = 'post'
    )`;
  const [prev, next] = await Promise.all([
    one<Record<string, unknown>>(
      `${pivotCte}
       select p.id, p.display_id, p.title, p.slug, p.cover_url, p.published_at
         from ${table('posts')} p, cur
        where p.status = 'publish' and p.type = 'post' and p.id <> cur.id
          and (coalesce(p.published_at, to_timestamp(p.created_at)::timestamp), p.id) < (cur.pivot, cur.id)
        order by coalesce(p.published_at, to_timestamp(p.created_at)::timestamp) desc, p.id desc
        limit 1`, [postId],
    ).catch(() => null),
    one<Record<string, unknown>>(
      `${pivotCte}
       select p.id, p.display_id, p.title, p.slug, p.cover_url, p.published_at
         from ${table('posts')} p, cur
        where p.status = 'publish' and p.type = 'post' and p.id <> cur.id
          and (coalesce(p.published_at, to_timestamp(p.created_at)::timestamp), p.id) > (cur.pivot, cur.id)
        order by coalesce(p.published_at, to_timestamp(p.created_at)::timestamp) asc, p.id asc
        limit 1`, [postId],
    ).catch(() => null),
  ]);
  const [related, random, popular, category, feeds] = await Promise.all([
    navRelatedPosts(postId),
    navPostList(postId, 'order by random()'),
    navPostList(postId, 'order by p.view_count desc, p.id desc'),
    navCategoryPosts(postId),
    navFeedItems(),
  ]);
  const timeZone = await siteTimeZone();
  return {
    prev: prev ? sanitizePostForResponse(prev, false, timeZone) : null,
    next: next ? sanitizePostForResponse(next, false, timeZone) : null,
    related,
    random,
    popular,
    category,
    feeds,
  };
}

/** 导航卡片用的文章列：够画卡片、拼链接就行，不带正文这些重字段。 */
const NAV_POST_COLUMNS = `p.id, p.display_id, p.title, p.slug, p.cover_url,
  p.created_at, p.published_at, p.view_count, p.comment_count`;

/** 一组标签页一次给多少篇。页面上按 5~6 篇一页切，翻页是前端的事。 */
const NAV_LIST_LIMIT = 12;
/** 友链更新给几条：这一组每次刷新都会重新随机（见 navFeedItems 的注释）。 */
const NAV_FEEDS_LIMIT = 5;

/** 随机 / 热门这类与当前文章无关的清单（当前文章自己不在里面）。 */
async function navPostList(postId: number, orderSql: string) {
  const rows = await many<Record<string, unknown>>(
    `select ${NAV_POST_COLUMNS} from ${table('posts')} p
      where p.status = 'publish' and p.type = 'post' and p.id <> $1
      ${orderSql} limit ${NAV_LIST_LIMIT}`,
    [postId],
  ).catch(() => []);
  return attachPostRelations(rows, false, true);
}

/**
 * 相关文章：跟当前文章同分类或同标签的，按「共享关系越多越靠前」排。
 *
 * 只按发布时间排的话，每篇文章看到的都是最近的几篇 —— 那是「最新文章」
 * 而不是「相关文章」；按共享关系数排才是真的相关。
 */
async function navRelatedPosts(postId: number) {
  const rows = await many<Record<string, unknown>>(
    `select ${NAV_POST_COLUMNS}, count(*) as shared
       from ${table('posts')} p
       join ${table('relationships')} r on r.post_id = p.id
       join ${table('metas')} m on m.id = r.meta_id
      where p.status = 'publish' and p.type = 'post' and p.id <> $1
        and m.type in ('category', 'tag')
        and m.id in (select r2.meta_id from ${table('relationships')} r2 where r2.post_id = $1)
      group by p.id
      order by shared desc, coalesce(p.published_at, to_timestamp(p.created_at)::timestamp) desc, p.id desc
      limit ${NAV_LIST_LIMIT}`,
    [postId],
  ).catch(() => []);
  return attachPostRelations(rows, false, true);
}

/** 分类文章：与当前文章同分类的那些（当前文章自己不在里面）。 */
async function navCategoryPosts(postId: number) {
  const rows = await many<Record<string, unknown>>(
    `select ${NAV_POST_COLUMNS}
       from ${table('posts')} p
       join ${table('relationships')} r on r.post_id = p.id
       join ${table('metas')} m on m.id = r.meta_id
      where p.status = 'publish' and p.type = 'post' and p.id <> $1 and m.type = 'category'
        and m.id in (select r2.meta_id from ${table('relationships')} r2 where r2.post_id = $1)
      group by p.id
      order by coalesce(p.published_at, to_timestamp(p.created_at)::timestamp) desc, p.id desc
      limit ${NAV_LIST_LIMIT}`,
    [postId],
  ).catch(() => []);
  return attachPostRelations(rows, false, true);
}

/**
 * 友链更新：订阅源里最近更新的那几篇。
 *
 * 两个来源都算：站内的 RSS 订阅（ul_feed_items）和外部聚合源
 * （ul_feed_external_items）。同一篇文章两个源都收的话，按链接去重留一条。
 *
 * 这一组每次请求都重新随机取（limit 取最新的几条之后随机打散），所以点
 * 「换一批」能换到不一样的 —— 前端对这一组是重新调接口，不是翻页。
 */
async function navFeedItems() {
  const [rss, external] = await Promise.all([
    many<Record<string, unknown>>(
      `select fi.title, fi.link, rs.site_name, rs.site_url, fi.pub_date
         from ${table('feed_items')} fi
         join ${table('rss_subscriptions')} rs on fi.subscription_id = rs.id
        where fi.pub_date is not null
        order by fi.pub_date desc nulls last, fi.id desc
        limit ${NAV_LIST_LIMIT}`,
    ).catch(() => []),
    many<Record<string, unknown>>(
      `select fei.title, fei.link, coalesce(nullif(fei.site_name, ''), fes.name) as site_name,
              '' as site_url, fei.pub_date
         from ${table('feed_external_items')} fei
         join ${table('feed_external_sources')} fes on fei.source_id = fes.id
        where fes.enabled = true and fei.pub_date is not null
        order by fei.pub_date desc nulls last, fei.id desc
        limit ${NAV_LIST_LIMIT}`,
    ).catch(() => []),
  ]);
  const seen = new Set<string>();
  const merged = [...rss, ...external]
    .filter((row) => {
      const key = feedLinkKey(row.link);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => Number(b.pub_date || 0) - Number(a.pub_date || 0));
  // 打散一下：同一篇文章别总排在最前面（订阅源的更新频率差很多，
  // 不打散的话「换一批」看着像没换）。
  const picked = merged.slice(0, NAV_LIST_LIMIT);
  for (let i = picked.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [picked[i], picked[j]] = [picked[j], picked[i]];
  }
  return picked.slice(0, NAV_FEEDS_LIMIT).map((row) => ({
    title: String(row.title || ''),
    link: String(row.link || ''),
    site_name: String(row.site_name || ''),
    site_url: String(row.site_url || ''),
    pub_date: Number(row.pub_date || 0),
  }));
}

/** 链接去重用的键：去掉查询串和末尾斜杠，同一篇文章的多个地址算一条。 */
function feedLinkKey(link: unknown) {
  const raw = String(link || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    return `${url.host}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return raw.replace(/\/+$/, '');
  }
}

export async function resolvePublicPostPath(pathname: string, reader: ReadVisitor | null = null, signal?: AbortSignal) {
  const structure = await optionValue('permalink_structure', '/posts/%postname%');
  if (!structure || structure === '/posts/%postname%') return null;
  const target = parsePermalinkPath(pathname, structure);
  if (!target) return null;
  if (target.displayId) return getPostBy('display_id', target.displayId, reader, true, false, signal);
  if (target.id) return getPostBy('id', target.id, reader, true, false, signal);
  if (target.slug) return getPostBy('slug', target.slug, reader, true, false, signal);
  return null;
}

export async function searchPublicPosts(query: string, limit = 20, signal?: AbortSignal) {
  const term = query.trim();
  if (!term) return { results: [], total: 0, mode: 'keyword' };
  const result = await listPosts({ search: term, perPage: Math.min(50, Math.max(1, limit)), status: 'publish', signal });
  return { results: result.data, total: result.meta.total, mode: 'keyword' };
}

export async function listPublicContent(
  name: PublicContentTable,
  params: { page?: number; perPage?: number; signal?: AbortSignal } = {},
) {
  const page = Math.max(1, params.page || 1);
  const perPage = Math.min(500, Math.max(1, params.perPage || 20));
  const offset = (page - 1) * perPage;
  const status = name === 'links' ? 1 : name === 'albums' ? 'public' : 'publish';
  const order = name === 'links'
    ? 'case when order_num > 0 then order_num else id end asc, id asc'
    : name === 'albums'
      ? 'sort_order asc, created_at desc'
      : 'created_at desc, id desc';
  const total = await one<{ count: string }>(
    `select count(*)::text as count from ${table(name)} where status = $1`,
    [status],
    params.signal,
  ).catch(() => null);
  const rows = await many<Record<string, unknown>>(
    `select * from ${table(name)} where status = $1 order by ${order} limit $2 offset $3`,
    [status, perPage, offset],
    params.signal,
  ).catch(() => []);
  // 友链表里也有同步来源标识 —— 公开接口整行直出就会把它带出去。
  const cleanRows = stripSiteOriginList(rows);
  const count = Number(total?.count || 0);
  // 友链的「最后更新」取自各自 RSS 已抓回来的条目，聚合逻辑见 lastPostAtByFeed。
  const lastPostByRss = name === 'links' && rows.length
    ? await lastPostAtByFeed(rows.map((row) => String(row.rss_url || '')))
    : new Map<string, number>();
  return {
    // 友链存了站长邮箱（拿来算 Gravatar），而这里是 select * 直出的公开接口。
    // 邮箱换成算好的头像 URL 再发出去 —— 否则等于把友链站长的邮箱挂在公网上。
    data: name === 'links'
      ? cleanRows.map(({ email, ...rest }) => ({
          ...rest,
          avatar: friendLinkAvatar({ email: String(email || ''), logo: String(rest.logo || ''), iconUrl: String(rest.icon_url || '') }, 256),
          // 没抓到 / 没填 RSS 的给 0，前端据此不显示时间
          last_post_at: lastPostByRss.get(String(rest.rss_url || '').trim()) || 0,
        }))
      : Array.from(cleanRows),
    meta: { total: count, page, per_page: perPage, total_pages: Math.max(1, Math.ceil(count / perPage)) },
    pagination: { total: count, page, per_page: perPage, total_pages: Math.max(1, Math.ceil(count / perPage)) },
  };
}

export async function listPublicFootprints(
  filters: { city?: string; country?: string; route?: string; keyword?: string; signal?: AbortSignal } = {},
) {
  const where = [`p.type = 'post'`, `p.status = 'publish'`, `pf.place_id is not null`];
  const params: unknown[] = [];
  const addIlike = (sql: string, value: string | undefined) => {
    const term = String(value || '').trim();
    if (!term) return;
    params.push(`%${term}%`);
    where.push(sql.replaceAll('?', `$${params.length}`));
  };
  addIlike(`coalesce(fp.city_name,'') ilike ?`, filters.city);
  addIlike(`(coalesce(fp.country_name,'') ilike ? or coalesce(fp.country_code,'') ilike ?)`, filters.country);
  addIlike(`fr.name ilike ?`, filters.route);
  addIlike(
    `(coalesce(fp.city_name,'') ilike ? or coalesce(fp.country_name,'') ilike ? or coalesce(fp.country_code,'') ilike ?)`,
    filters.keyword,
  );
  return many<Record<string, unknown>>(
    `select pf.id, pf.post_id, p.status, p.title, p.slug, p.cover_url, p.display_id, p.created_at,
            pf.visited_at, pf.route_order, coalesce(pf.keywords,'') as keywords,
            coalesce(fp.id,0) as place_id, coalesce(fp.country_name,'') as country_name,
            coalesce(fp.country_code,'') as country_code, coalesce(fp.city_name,'') as city_name,
            fp.latitude, fp.longitude, coalesce(fr.id,0) as route_id, coalesce(fr.name,'') as route_name
     from ${table('post_footprints')} pf
     join ${table('posts')} p on p.id = pf.post_id
     left join ${table('footprint_places')} fp on fp.id = pf.place_id
     left join ${table('footprint_routes')} fr on fr.id = pf.route_id
     where ${where.join(' and ')}
     order by coalesce(nullif(pf.visited_at,0), p.created_at) desc, pf.id desc
     limit 200`,
    params,
    filters.signal,
  ).catch(() => []);
}

/**
 * 按邮箱查一个访客的公开档案，给侧栏「欢迎回来」用。
 *
 * 前台只在 localStorage 里存了访客自己填过的昵称 / 邮箱 / 网址（评论表单缓存的），
 * 头像要 MD5 算 Gravatar、等级要聚合评论数，这两件事都得后端做。
 *
 * **只返回公开信息**：邮箱本身不回显（前端本来就有），也不暴露 IP、具体评论内容。
 * 查不到就返回 found:false，让前台退回默认欢迎语。
 */
export async function visitorProfileByEmail(email: string) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized || !normalized.includes('@')) return { found: false };

  const [base, sofa, sitePosts] = await Promise.all([
    one<{ n: string; posts: string; name: string; first_at: string; last_at: string }>(
      `select count(*)::text as n,
              count(distinct post_id)::text as posts,
              max(author_name) as name,
              min(created_at)::text as first_at,
              max(created_at)::text as last_at
       from ${table('comments')}
       where status = 'approved' and lower(author_email) = $1`,
      [normalized],
    ).catch(() => null),
    // 沙发 = 某篇文章的第一条评论是他留的
    //
    // 原来的写法是「把所有已通过评论按 post_id 去重取最早一条，再筛邮箱」——
    // 全表扫 + 排序（实测生产库 2,311 行、7.167 ms），而这个接口是匿名的，
    // 可以被随便刷。
    //
    // 现在先把范围收窄成「这个人评论过的那些文章」（走 idx_comments_author_email，
    // 实测 0.186 ms，快 38 倍），再在这些文章里取最早一条。
    // 语义不变：仍然只统计「该文章最早的那条评论是他留的」那些文章。
    one<{ n: string }>(
      `select count(*)::text as n from (
         select distinct on (c.post_id) c.post_id, lower(c.author_email) as em
         from ${table('comments')} c
         where c.status = 'approved' and c.post_id in (
           select post_id from ${table('comments')}
           where status = 'approved' and lower(author_email) = $1
         )
         order by c.post_id, c.created_at asc, c.id asc
       ) firsts where firsts.em = $1`,
      [normalized],
    ).catch(() => null),
    one<{ n: string }>(
      `select count(*)::text as n from ${table('posts')} where status = 'publish'`,
    ).catch(() => null),
  ]);

  const count = Number(base?.n || 0);
  if (!count) return { found: false };

  const postsCommented = Number(base?.posts || 0);
  const totalPosts = Number(sitePosts?.n || 0);

  return {
    found: true,
    name: String(base?.name || ''),
    avatar: gravatarUrlForEmail(normalized, 256),
    level: levelForCount(count),
    comment_count: count,
    // 覆盖率按「评论过的文章数 / 站点文章数」算，不是按评论条数 ——
    // 在同一篇下面刷十条不该等于读了十篇。
    posts_commented: postsCommented,
    total_posts: totalPosts,
    coverage: totalPosts > 0 ? Math.round((postsCommented / totalPosts) * 100) : 0,
    sofa_count: Number(sofa?.n || 0),
    first_comment_at: Number(base?.first_at || 0) || null,
    last_comment_at: Number(base?.last_at || 0) || null,
  };
}

export async function listPostComments(postId: number) {
  // join users 是为了拿 role —— 博主的地理位置不对外露（理由见 listComments
  // 里那段注释）。这个函数只服务前台，没有 authed 分支，一律隐藏。
  const rows = await many<Record<string, unknown>>(
    `select c.*, u.role as user_role, coalesce((
          select au.avatar from ${table('users')} au
          where lower(trim(au.email)) = lower(trim(coalesce(c.author_email,'')))
            and coalesce(au.avatar, '') <> ''
          limit 1
        ), '') as site_avatar
     from ${table('comments')} c
     left join ${table('users')} u on u.id = c.user_id
     where c.post_id = $1 and c.status = 'approved'
     order by c.created_at asc, c.id asc`,
    [postId],
  ).catch(() => []);
  const friendIndex = await friendLinkIndex();
  return rows.map(({ author_agent, ...row }) => ({
    ...row,
    geo: row.user_role === 'admin' ? null : commentGeoFromRow(row.geo),
    friend: matchFriendBadge(String(row.author_url || ''), friendIndex),
    avatar_url: gravatarUrlForEmail(String(row.author_email || ''), 256),
    avatar_candidates: avatarCandidates(String(row.author_email || ''), String(row.site_avatar || ''), 64),
    // 只下发「系统 · 浏览器」两个短名，UA 全串不出站。
    ...shortUserAgent(author_agent),
    ...ANONYMOUS_COMMENT_REDACTIONS,
  }));
}

/**
 * 说说列表。
 *
 * `authed` 现在表示「是不是管理员」：非公开的说说只对管理员可见。
 */
export async function listMoments(params: { page?: number; perPage?: number; authed?: boolean; visibility?: string; likeVisitor?: string; signal?: AbortSignal } = {}) {
  const page = Math.max(1, params.page || 1);
  const perPage = Math.min(500, Math.max(1, params.perPage || 20));
  const offset = (page - 1) * perPage;
  const visibility = params.authed ? String(params.visibility || '').trim() : 'public';
  const whereSql = visibility ? 'where visibility = $1' : '';
  const filterParams: unknown[] = visibility ? [visibility] : [];
  const visitorParam = filterParams.length + 1;
  const queryParams: unknown[] = [...filterParams, params.likeVisitor || ''];
  const total = await one<{ count: string }>(
    `select count(*)::text as count from ${table('moments')} ${whereSql}`,
    filterParams,
    params.signal,
  ).catch(() => null);
  const rows = await many<Record<string, unknown>>(
    `select m.*,
       (select count(*)::integer from ${table('moment_likes')} ml where ml.moment_id = m.id) as like_count,
       (select count(*)::integer from ${table('moment_comments')} mc where mc.moment_id = m.id and mc.status = 'approved') as comment_count,
       case when $${visitorParam} = '' then false else exists (
         select 1 from ${table('moment_likes')} ml where ml.moment_id = m.id and ml.visitor_token = $${visitorParam}
       ) end as liked
     from ${table('moments')} m ${whereSql}
     order by is_pinned desc, created_at desc, id desc
     limit $${queryParams.length + 1} offset $${queryParams.length + 2}`,
    [...queryParams, perPage, offset],
    params.signal,
  ).catch(() => []);
  const count = Number(total?.count || 0);
  return {
    data: { moments: rows, total: count },
    meta: { total: count, page, per_page: perPage, total_pages: Math.max(1, Math.ceil(count / perPage)) },
    pagination: { total: count, page, per_page: perPage, total_pages: Math.max(1, Math.ceil(count / perPage)) },
  };
}

export async function recentMomentTags(limit = 8) {
  const rows = await many<{ content: string }>(
    `select content from ${table('moments')} where visibility = 'public' order by created_at desc limit 200`,
  ).catch(() => []);
  const counts = new Map<string, number>();
  for (const row of rows) {
    for (const match of String(row.content || '').matchAll(/#([\p{Letter}\p{Number}_-]{1,40})/gu)) {
      counts.set(match[1], (counts.get(match[1]) || 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, Math.min(20, Math.max(1, limit)))
    .map(([name, count]) => ({ name, count }));
}

export async function getPublicAlbum(idOrSlug: string, page = 1, perPage = 20) {
  const album = await one<Record<string, unknown>>(
    `select * from ${table('albums')} where (id::text = $1 or slug = $1) and status = 'public'`, [idOrSlug],
  ).catch(() => null);
  if (!album) return null;
  const safePage = Math.max(1, page);
  const safePerPage = Math.min(500, Math.max(1, perPage));
  const [photos, total] = await Promise.all([
    many<Record<string, unknown>>(
      `select * from ${table('media')} where album_id = $1 and category = 'image' order by created_at desc limit $2 offset $3`,
      [album.id, safePerPage, (safePage - 1) * safePerPage],
    ).catch(() => []),
    one<{ count: string }>(`select count(*)::text as count from ${table('media')} where album_id = $1 and category = 'image'`, [album.id])
      .catch(() => null),
  ]);
  return { ...stripSiteOrigin(album), album, photos: stripSiteOriginList(photos), total: Number(total?.count || 0), page: safePage };
}

export async function listComments(params: {
  page?: number;
  perPage?: number;
  status?: string;
  excludeAdmin?: boolean;
  postId?: number;
  topLevel?: boolean;
  order?: string;
  userId?: number;
  search?: string;
  /**
   * 是不是管理员 —— 后台管理界面要看邮箱和 IP；其它人拿到的都是脱敏版本。
   *
   * 调用方必须按 session.role 判定：普通已登录用户看到的应该和匿名访客一样。
   */
  authed?: boolean;
  /** 点赞访客 token（cookie utterlog_comment_like），用来标出「我点过赞」。 */
  likeVisitor?: string;
  /**
   * 服务端验签过的评论归属凭证哈希表（评论 id → commentOwnerHash(visitor_id)）。
   * 私密评论只给持有对应 HttpOnly 签名 Cookie 的作者本人看正文；不再接受
   * 客户端 query 自报的 visitor_id。
   */
  commentOwnerHashes?: Record<number, string>;
  /** 当前访客是不是站长 —— 站长能看所有私密评论。 */
  viewerIsAdmin?: boolean;
  /** 超时信号：超时后底层查询会被真正取消。 */
  signal?: AbortSignal;
} = {}) {
  // A visitor may comment from another browser, so an authenticated account or
  // email takes precedence over the browser-local visitor id. Comments without
  // a stable identity must remain separate rather than being merged by name.
  //
  // 邮箱那一支是哈希不是明文，而且必须和评论排行榜用同一个表达式：
  // 这把键是「同一个人」的判定依据，两边口径不一致时同一个人在评论列表和
  // 排行榜里就是两个人（榜单会裂成两行，累计评论数也对不上）。
  const visitorIdentity = (alias: string) => `case
    when ${alias}.user_id > 0 then 'user:' || ${alias}.user_id::text
    when nullif(lower(trim(coalesce(${alias}.author_email, ''))), '') is not null
      then 'email:' || ${emailIdentityHashSql(alias)}
    when nullif(${alias}.visitor_id, '') is not null then 'visitor:' || ${alias}.visitor_id
    else 'comment:' || ${alias}.id::text
  end`;
  const page = Math.max(1, params.page || 1);
  const perPage = Math.min(500, Math.max(1, params.perPage || 20));
  const offset = (page - 1) * perPage;
  const where: string[] = [];
  const queryParams: unknown[] = [];
  const status = params.status || 'approved';
  if (status) {
    const statuses = status.split(',').map((part) => part.trim()).filter(Boolean);
    if (statuses.length > 1) {
      const placeholders = statuses.map((part) => {
        queryParams.push(part);
        return `$${queryParams.length}`;
      });
      where.push(`c.status in (${placeholders.join(',')})`);
    } else {
      queryParams.push(statuses[0] || 'approved');
      where.push(`c.status = $${queryParams.length}`);
    }
  }
  if (params.postId && params.postId > 0) {
    queryParams.push(params.postId);
    where.push(`c.post_id = $${queryParams.length}`);
  }
  if (params.topLevel) where.push(`(c.parent_id is null or c.parent_id = 0)`);
  if (params.userId && params.userId > 0) {
    queryParams.push(params.userId);
    where.push(`c.user_id = $${queryParams.length}`);
  }
  if (params.search?.trim()) {
    queryParams.push(`%${params.search.trim()}%`);
    where.push(`(c.content ilike $${queryParams.length} or c.author_name ilike $${queryParams.length} or c.author_email ilike $${queryParams.length})`);
  }
  if (params.excludeAdmin) {
    where.push(`coalesce(u.role, '') != 'admin'`);
    const adminEmails = await many<{ email: string }>(`select lower(trim(email)) as email from ${table('users')} where role = 'admin'`).catch(() => []);
    const emails = adminEmails.map((row) => row.email).filter(Boolean);
    if (emails.length) {
      queryParams.push(emails);
      where.push(`lower(trim(coalesce(c.author_email,''))) != all($${queryParams.length}::text[])`);
    }
  }
  const whereSql = where.length ? `where ${where.join(' and ')}` : '';
  const total = await one<{ count: string }>(
    `select count(*)::text as count
     from ${table('comments')} c
     left join ${table('users')} u on u.id = c.user_id
     ${whereSql}`,
    queryParams,
    params.signal,
  ).catch(() => null);
  // 点赞态要在 count 查询之后再加参数 —— count 用的是同一批 whereSql 占位符，
  // 提前塞参数会让两处的参数个数对不上。
  queryParams.push(String(params.likeVisitor || ''));
  const likeVisitorParam = `$${queryParams.length}`;
  const rows = await many<Record<string, unknown>>(
    `select c.*,
            p.title as post_title, p.slug as post_slug, p.type as post_type, p.display_id as post_display_id,
            p.created_at as post_created_at, p.published_at as post_published_at,
            p.comment_count as post_comment_count,
            coalesce(u.role,'') as user_role,
            coalesce(visitor_stats.comment_count, 1) as visitor_comment_count,
            pc.author_name as parent_author, pc.content as parent_content, pc.created_at as parent_created_at,
            (select count(*)::int from ${table('comment_likes')} cl where cl.comment_id = c.id) as like_count,
            exists(select 1 from ${table('comment_likes')} cl2
                   where cl2.comment_id = c.id and cl2.visitor_token = ${likeVisitorParam}) as liked,
            coalesce((
              select au.avatar from ${table('users')} au
              where lower(trim(au.email)) = lower(trim(coalesce(c.author_email,'')))
                and coalesce(au.avatar, '') <> ''
              limit 1
            ), '') as site_avatar
     from ${table('comments')} c
     left join ${table('posts')} p on p.id = c.post_id
     left join ${table('users')} u on u.id = c.user_id
     left join ${table('comments')} pc on pc.id = c.parent_id
     left join (
       select ${visitorIdentity('vc')} as identity_key, count(*)::int as comment_count
       from ${table('comments')} vc
       where vc.status = 'approved'
       group by 1
     ) visitor_stats on visitor_stats.identity_key = ${visitorIdentity('c')}
     ${whereSql}
     order by c.created_at ${normalizeDirection(params.order)}, c.id ${normalizeDirection(params.order)}
     limit $${queryParams.length + 1} offset $${queryParams.length + 2}`,
    [...queryParams, perPage, offset],
    params.signal,
  ).catch(() => []);
  const friendIndex = await friendLinkIndex();
  const ownerHashes = params.commentOwnerHashes || {};
  // 等级和累计评论数原来是写死的 comment_count: 1 / level: 1 —— 所有人永远
  // 显示 Lv.1、1 条评论，跟实际完全无关（线上有人已经 25 条，照样显示 Lv.1）。
  const { byEmail, byUser } = await commentCountsByAuthor(rows);
  const data = rows.map((row) => {
    const parentContent = String(row.parent_content || '');
    // 私密评论：正文只给站长和持有签名归属 Cookie 的作者本人看，别人拿到的是
    // 空串 + masked 标记，前端据此渲染打码骨架（原站 .cmt-mosaic 的效果）。
    const isPrivate = row.is_private === true || row.is_private === 't';
    const visitorIdValue = String(row.visitor_id || '');
    const ownerHash = ownerHashes[Number(row.id)] || '';
    const isOwner = Boolean(ownerHash) && visitorIdValue !== '' && ownerHash === commentOwnerHash(visitorIdValue);
    const masked = isPrivate && !params.viewerIsAdmin && !isOwner;
    const uid = Number(row.user_id || 0);
    const mail = String(row.author_email || '').trim().toLowerCase();
    const authorCommentCount = (uid > 0 ? byUser.get(uid) : undefined)
      ?? (mail ? byEmail.get(mail) : undefined)
      ?? 1;  // 查不到就按 1 算，至少不会显示 0
    // 博主的地理位置不对外露 —— 访客的归属地是社区氛围的一部分，但博主每条
    // 评论都标出常驻城市等于公开自己的行踪。在后端抹掉而不是只在前台隐藏：
    // 否则 API 照样查得到。后台（authed）保留，站长自己要能看。
    const isAdmin = row.user_role === 'admin';
    const hideGeo = isAdmin && !params.authed;
    const { author_agent, ...safeRow } = row;
    return {
      ...safeRow,
      geo: hideGeo ? null : commentGeoFromRow(row.geo),
      author: row.author_name,
      email: row.author_email,
      url: normalizeHttpUrl(row.author_url),
      ip: row.author_ip,
      friend: matchFriendBadge(String(row.author_url || ''), friendIndex),
      // 只下发「系统 · 浏览器」两个短名，UA 全串不出站。
      ...shortUserAgent(author_agent),
      avatar_url: gravatarUrlForEmail(String(row.author_email || ''), 256),
      author_avatar: gravatarUrlForEmail(String(row.author_email || ''), 256),
      avatar_candidates: avatarCandidates(String(row.author_email || ''), String(row.site_avatar || ''), 64),
      is_admin: isAdmin,
      comment_count: authorCommentCount,
      level: levelForCount(authorCommentCount),
      like_count: Number(row.like_count || 0),
      liked: Boolean(row.liked),
      is_private: isPrivate,
      masked,
      content: masked ? '' : String(row.content || ''),
      parent: row.parent_id ? {
        id: row.parent_id,
        author: row.parent_author,
        content: [...parentContent].length > 100 ? `${[...parentContent].slice(0, 100).join('')}...` : parentContent,
        created_at: row.parent_created_at,
      } : undefined,
      // 放最后 —— 上面无论怎么组装，脱敏都是最后一道，以后加字段也不会绕过它
      ...(params.authed ? {} : ANONYMOUS_COMMENT_REDACTIONS),
    };
  });
  const count = Number(total?.count || 0);
  return {
    data,
    meta: { total: count, page, per_page: perPage, total_pages: Math.max(1, Math.ceil(count / perPage)) },
    pagination: { total: count, page, per_page: perPage, total_pages: Math.max(1, Math.ceil(count / perPage)) },
  };
}

export async function loadHomePageDataDirect(page: number, signal?: AbortSignal) {
  const perPage = Number(await optionValue('posts_per_page', '10').catch(() => '10')) || 10;
  const [postsRes, momentsRes, commentsRes] = await Promise.all([
    listPosts({ page, perPage, status: 'publish', fields: 'summary', signal }),
    listMoments({ perPage: 12, signal }),
    listComments({ perPage: 10, status: 'approved', excludeAdmin: true, order: 'desc', signal }),
  ]);
  const moments = momentsRes.data.moments || [];
  return {
    posts: (postsRes.data || []).filter((post: any) => post.id != null && post.title),
    page,
    totalPages: postsRes.meta.total_pages || 1,
    latestMoment: moments[0] || null,
    // 首页信息流要混排说说，主题按时间合并文章与说说
    recentMoments: moments,
    latestComments: commentsRes.data || [],
    perPage,
  };
}
