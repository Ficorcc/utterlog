import { table } from '../config';
import { many } from '../db/helpers';
import { avatarCandidates } from './avatar';

/**
 * 控制面板上的两个榜单：年度评论排行榜 + 年度精选评论榜。
 *
 * 两个榜单都是「每年 1 月 1 日清零、从头开始」：
 *   - 排行榜只统计当年创建的评论（评论次数 + 留言次数）；
 *   - 精选榜只展示当年被设为精选的评论。
 * 跨年之后自然从零开始，不需要定时任务去清数据。
 *
 * 「年」的边界按站点时区算（Asia/Shanghai），跨时区看站点的访客看到的
 * 「今年」才是同一个 —— 边界全部交给 SQL 里的 at time zone 处理。
 *
 * 身份归并沿用评论列表那一套口径（user_id → 邮箱 → visitor_id → 评论自身），
 * 这样榜上的名字跟评论里显示的「累计评论数」是同一个人。邮箱那一支算的是
 * 哈希而不是明文 —— 榜单是公开的，明文邮箱等于把访客邮箱清单挂到公网。
 *
 * 博主本人的评论不进排行榜：站长自己一年要回几百条留言，
 * 算进去榜首永远是自己，榜单就失去意义了。
 */

// 年度评论排行榜只取前 20 名（用户 2026-12-13 要求：从 10 名扩到 20 名）。
const RANKING_LIMIT = 20;
/**
 * 精选评论榜的条数上限。
 *
 * 以前是 0（不限）：/dashboard 是**匿名可访问**的公开页，每次访问都把
 * 当年所有精选评论连同正文、join 出来的文章字段全查出来 —— 上限都没有，
 * 刷一次页面就是一次全量查询。
 *
 * 现在给一个上限（面板是给人看的榜单，100 条足够），并且过滤改成可走
 * 索引的写法（见 listFeaturedComments）。
 */
const FEATURED_LIMIT = 100;

export type CommentRankingEntry = {
  key: string;
  author: string;
  /** 访客填的个人网站（评论时填的「网站」）：榜单上的名字点它跳过去。 */
  author_url: string;
  comment_count: number;
  message_count: number;
  total: number;
  last_at: number;
  avatar_candidates: string[];
};

export type FeaturedCommentEntry = {
  id: number;
  author: string;
  content: string;
  created_at: number;
  featured_at: number;
  post_title: string;
  post_slug: string;
  post_type: string;
  /** 文章链接要按后台的固定链接结构拼（/archives/%display_id%），所以这几个字段也得下发。 */
  post_id: number;
  post_display_id: number;
  post_published_at: string | number | null;
  post_created_at: string | number;
  avatar_candidates: string[];
};

type RankingRow = {
  identity_key: string;
  author: string;
  email: string;
  author_url: string;
  comment_count: number;
  message_count: number;
  total: number;
  last_at: number;
};

type MomentRow = {
  identity_key: string;
  author: string;
  email: string;
  author_url: string;
  total: number;
  last_at: number;
};

type FeaturedRow = {
  id: number;
  author: string;
  email: string;
  content: string;
  created_at: number;
  featured_at: number;
  post_title: string;
  post_slug: string;
  post_type: string;
  post_id: number;
  post_display_id: number;
  post_published_at: string | number | null;
  post_created_at: string | number;
};

type SiteAvatarRow = {
  email: string;
  avatar: string;
};

/**
 * 邮箱身份 → 稳定哈希的 SQL 表达式。
 *
 * 为什么不能是明文：identity_key 会作为 entries[].key 下发给浏览器，而控制面板
 * 是公开页 —— 明文邮箱等于把最近访客的邮箱清单挂在公网，任何人 curl 一次就能
 * 拖走。哈希放在 Postgres 侧算（md5 是 PostgreSQL 自带函数，不需要额外扩展），
 * 数据库这一侧就不会产出明文 key。
 *
 * 归一化口径（lower + trim）和改成哈希之前的明文键完全一致：
 * 少任何一步，A@x.com 与 a@x.com 就会被算成两个人。
 *
 * 所有按邮箱归并身份的地方都必须调用这一个函数：identity_key 是文章评论、
 * 说说评论和评论列表访客统计之间合并身份的键，算法或归一化口径差一点，
 * 同一个人的两条评论就合并不上，排行榜会裂成两行。
 */
export function emailIdentityHashSql(alias: string) {
  return `md5(lower(trim(coalesce(${alias}.author_email, ''))))`;
}

/** 当年 1 月 1 日零点与次年 1 月 1 日零点的 epoch 边界（按站点时区）。 */
const YEAR_BOUNDS = `
  select
    extract(year from (now() at time zone $1))::int as year,
    extract(epoch from (make_date(extract(year from (now() at time zone $1))::int, 1, 1) at time zone $1))::bigint as start_at,
    extract(epoch from (make_date(extract(year from (now() at time zone $1))::int + 1, 1, 1) at time zone $1))::bigint as end_at
`;

/** 管理员的身份清单：邮箱 / 昵称 / 用户名，用来把博主本人的评论剔出去。 */
const ADMIN_IDENTITIES = `
  admins as (
    select
      lower(trim(coalesce(email, ''))) as email,
      lower(trim(coalesce(nickname, ''))) as nickname,
      lower(trim(coalesce(username, ''))) as username
    from ${table('users')} where role = 'admin'
  ),
  admin_emails as (select email from admins where email <> ''),
  admin_names as (
    select nickname as name from admins where nickname <> ''
    union
    select username from admins where username <> ''
  )
`;

/**
 * 本站用户上传的头像：邮箱能对上就优先用它，
 * 比第三方头像站（Cravatar / Gravatar …）更准。
 */
async function siteAvatarMap(signal?: AbortSignal) {
  const rows = await many<SiteAvatarRow>(
    `select lower(trim(coalesce(email, ''))) as email, coalesce(avatar, '') as avatar
     from ${table('users')} where coalesce(trim(avatar), '') <> ''`,
    [],
    signal,
  ).catch(() => [] as SiteAvatarRow[]);
  const map = new Map<string, string>();
  for (const row of rows) {
    const email = String(row.email || '');
    if (email) map.set(email, String(row.avatar || ''));
  }
  return map;
}

export async function listCommentRanking(timeZone = 'Asia/Shanghai', limit = RANKING_LIMIT, signal?: AbortSignal) {
  const tz = String(timeZone || 'Asia/Shanghai');
  const [commentRows, momentRows, siteAvatars] = await Promise.all([
    many<RankingRow>(
      `with bounds as (${YEAR_BOUNDS}),
           ${ADMIN_IDENTITIES},
           base as (
             select
               case
                 when c.user_id > 0 then 'user:' || c.user_id::text
                 when nullif(lower(trim(coalesce(c.author_email, ''))), '') is not null
                   then 'email:' || ${emailIdentityHashSql('c')}
                 when nullif(c.visitor_id, '') is not null then 'visitor:' || c.visitor_id
                 else 'comment:' || c.id::text
               end as identity_key,
               coalesce(c.author_name, '') as author,
               lower(trim(coalesce(c.author_email, ''))) as email,
               coalesce(c.author_url, '') as author_url,
               c.created_at,
               case when p.type = 'guestbook' then 1 else 0 end as is_message
             from ${table('comments')} c
             left join ${table('posts')} p on p.id = c.post_id
             cross join bounds b
             where c.status = 'approved'
               and c.created_at >= b.start_at and c.created_at < b.end_at
               and not exists (select 1 from ${table('users')} u where u.id = c.user_id and u.role = 'admin')
               and lower(trim(coalesce(c.author_email, ''))) not in (select email from admin_emails)
               and lower(trim(coalesce(c.author_name, ''))) not in (select name from admin_names)
           )
       select
         identity_key,
         (array_agg(author order by created_at desc, author))[1] as author,
         (array_agg(email order by created_at desc, email))[1] as email,
         (array_agg(author_url order by created_at desc, author))[1] as author_url,
         count(*) filter (where is_message = 1)::int as message_count,
         count(*) filter (where is_message = 0)::int as comment_count,
         count(*)::int as total,
         max(created_at)::bigint as last_at
       from base
       group by identity_key
       order by total desc, last_at desc
       limit $2`,
      [tz, limit],
      signal,
    ).catch(() => [] as RankingRow[]),
    // 说说评论（moment_comments）与文章评论分表存放，单独查一次再按身份合并。
    many<MomentRow>(
      `with bounds as (${YEAR_BOUNDS}),
           ${ADMIN_IDENTITIES},
           base as (
             select
               case
                 when mu.id > 0 then 'user:' || mu.id::text
                 when nullif(lower(trim(coalesce(mc.author_email, ''))), '') is not null
                   then 'email:' || ${emailIdentityHashSql('mc')}
                 when nullif(mc.visitor_id, '') is not null then 'visitor:' || mc.visitor_id
                 else 'moment:' || mc.id::text
               end as identity_key,
               coalesce(mc.author_name, '') as author,
               lower(trim(coalesce(mc.author_email, ''))) as email,
               coalesce(mc.author_url, '') as author_url,
               mc.created_at
             from ${table('moment_comments')} mc
             left join lateral (
               select u.id from ${table('users')} u
               where lower(trim(coalesce(u.email, ''))) = lower(trim(coalesce(mc.author_email, '')))
               limit 1
             ) mu on true
             cross join bounds b
             where mc.status = 'approved'
               and mc.created_at >= b.start_at and mc.created_at < b.end_at
               and coalesce(mc.is_admin, false) = false
               and lower(trim(coalesce(mc.author_email, ''))) not in (select email from admin_emails)
               and lower(trim(coalesce(mc.author_name, ''))) not in (select name from admin_names)
           )
       select
         identity_key,
         (array_agg(author order by created_at desc, author))[1] as author,
         (array_agg(email order by created_at desc, email))[1] as email,
         (array_agg(author_url order by created_at desc, author))[1] as author_url,
         count(*)::int as total,
         max(created_at)::bigint as last_at
       from base
       group by identity_key`,
      [tz],
      signal,
    ).catch(() => [] as MomentRow[]),
    siteAvatarMap(signal),
  ]);

  const merged = new Map<string, {
    author: string;
    email: string;
    author_url: string;
    comment_count: number;
    message_count: number;
    total: number;
    last_at: number;
  }>();

  for (const row of commentRows) {
    const email = String(row.email || '');
    const authorUrl = String(row.author_url || '');
    const current = merged.get(row.identity_key);
    const commentCount = Number(row.comment_count || 0);
    const messageCount = Number(row.message_count || 0);
    if (current) {
      current.comment_count += commentCount;
      current.message_count += messageCount;
      current.total += Number(row.total || 0);
      current.last_at = Math.max(current.last_at, Number(row.last_at || 0));
      if (!current.email && email) current.email = email;
      if (!current.author_url && authorUrl) current.author_url = authorUrl;
      continue;
    }
    merged.set(row.identity_key, {
      author: String(row.author || ''),
      email,
      author_url: authorUrl,
      comment_count: commentCount,
      message_count: messageCount,
      total: Number(row.total || 0),
      last_at: Number(row.last_at || 0),
    });
  }

  // 说说评论算「评论」：它们同样是读者留下的评论，只是不在文章下面。
  for (const row of momentRows) {
    const email = String(row.email || '');
    const authorUrl = String(row.author_url || '');
    const total = Number(row.total || 0);
    if (!total) continue;
    const current = merged.get(row.identity_key);
    if (current) {
      current.comment_count += total;
      current.total += total;
      current.last_at = Math.max(current.last_at, Number(row.last_at || 0));
      if (!current.author_url && authorUrl) current.author_url = authorUrl;
      continue;
    }
    merged.set(row.identity_key, {
      author: String(row.author || ''),
      email,
      author_url: authorUrl,
      comment_count: total,
      message_count: 0,
      total,
      last_at: Number(row.last_at || 0),
    });
  }

  const entries: CommentRankingEntry[] = Array.from(merged.entries())
    .map(([key, item]) => ({
      key,
      author: item.author || '访客',
      author_url: item.author_url || '',
      comment_count: item.comment_count,
      message_count: item.message_count,
      total: item.total,
      last_at: item.last_at,
      avatar_candidates: avatarCandidates(item.email, siteAvatars.get(item.email) || '', 64),
    }))
    .sort((a, b) => (b.total - a.total) || (b.last_at - a.last_at))
    .slice(0, Math.max(1, limit));

  return { entries };
}

/**
 * 精选评论榜：按「设为精选的时刻」从新到旧排，只取当年被设为精选的。
 *
 * featured_at 是新增的一列（记录勾选那一刻）；老数据兜底用 updated_at 近似。
 * 私密评论（只给作者本人和站长看）不进公开榜单。
 *
 * 过滤条件分两段（这是能走索引的关键）：
 *
 *   1. 有 featured_at 的行：`featured_at > 0` 且落在当年区间内 ——
 *      idx_comments_featured_at 是 `featured_at desc where featured = true`
 *      的部分索引，这个条件正好能用上（以前那条 `case when ... end` 表达式
 *      把索引废掉了，整张 comments 表全扫）。
 *   2. 老数据（featured_at = 0）：用 updated_at 近似，集合很小（只有
 *      没记下精选时刻的那几行），兜底算一次不影响。
 *
 * 条数有上限（FEATURED_LIMIT）：/dashboard 是匿名可访问的公开页。
 */
export async function listFeaturedComments(timeZone = 'Asia/Shanghai', limit = FEATURED_LIMIT, signal?: AbortSignal) {
  const tz = String(timeZone || 'Asia/Shanghai');
  const capped = Number(limit) > 0 ? Math.floor(Number(limit)) : FEATURED_LIMIT;
  const [rows, siteAvatars] = await Promise.all([
    many<FeaturedRow>(
      `with bounds as (${YEAR_BOUNDS}),
           marked as (
             -- 有精选时刻的：走 idx_comments_featured_at
             select c.id, c.author_name, c.author_email, c.content, c.created_at, c.featured_at as featured_mark, c.post_id
             from ${table('comments')} c
             cross join bounds b
             where c.featured = true and c.featured_at > 0
               and c.featured_at >= b.start_at and c.featured_at < b.end_at
               and c.status = 'approved'
               and coalesce(c.is_private, false) = false
             union all
             -- 老数据：没有精选时刻，用 updated_at 近似（集合很小）
             select c.id, c.author_name, c.author_email, c.content, c.created_at,
                    coalesce(c.updated_at, 0) as featured_mark, c.post_id
             from ${table('comments')} c
             cross join bounds b
             where c.featured = true and c.featured_at = 0
               and coalesce(c.updated_at, 0) > 0
               and coalesce(c.updated_at, 0) >= b.start_at and coalesce(c.updated_at, 0) < b.end_at
               and c.status = 'approved'
               and coalesce(c.is_private, false) = false
           )
       select
         m.id,
         coalesce(m.author_name, '') as author,
         lower(trim(coalesce(m.author_email, ''))) as email,
         m.content,
         m.created_at,
         m.featured_mark as featured_at,
         coalesce(p.title, '') as post_title,
         coalesce(p.slug, '') as post_slug,
         coalesce(p.type, '') as post_type,
         coalesce(p.id, 0) as post_id,
         coalesce(p.display_id, 0) as post_display_id,
         p.published_at as post_published_at,
         coalesce(p.created_at, 0) as post_created_at
       from marked m
       left join ${table('posts')} p on p.id = m.post_id
       order by m.featured_mark desc, m.id desc
       limit $2`,
      [tz, capped],
      signal,
    ).catch(() => [] as FeaturedRow[]),
    siteAvatarMap(signal),
  ]);

  const items: FeaturedCommentEntry[] = rows.map((row) => {
    const email = String(row.email || '');
    return {
      id: Number(row.id || 0),
      author: String(row.author || '访客'),
      content: String(row.content || ''),
      created_at: Number(row.created_at || 0),
      featured_at: Number(row.featured_at || 0),
      post_title: String(row.post_title || ''),
      post_slug: String(row.post_slug || ''),
      post_type: String(row.post_type || ''),
      post_id: Number(row.post_id || 0),
      post_display_id: Number(row.post_display_id || 0),
      post_published_at: row.post_published_at ?? null,
      post_created_at: Number(row.post_created_at || 0),
      avatar_candidates: avatarCandidates(email, siteAvatars.get(email) || '', 64),
    };
  });

  return { items };
}
