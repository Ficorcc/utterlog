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
// 精选评论榜不设条数上限：被设为精选的评论全部列出来（0 = 不限）。
const FEATURED_LIMIT = 0;

export type CommentRankingEntry = {
  key: string;
  author: string;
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
  comment_count: number;
  message_count: number;
  total: number;
  last_at: number;
};

type MomentRow = {
  identity_key: string;
  author: string;
  email: string;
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
async function siteAvatarMap() {
  const rows = await many<SiteAvatarRow>(
    `select lower(trim(coalesce(email, ''))) as email, coalesce(avatar, '') as avatar
     from ${table('users')} where coalesce(trim(avatar), '') <> ''`,
  ).catch(() => [] as SiteAvatarRow[]);
  const map = new Map<string, string>();
  for (const row of rows) {
    const email = String(row.email || '');
    if (email) map.set(email, String(row.avatar || ''));
  }
  return map;
}

export async function listCommentRanking(timeZone = 'Asia/Shanghai', limit = RANKING_LIMIT) {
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
         count(*) filter (where is_message = 1)::int as message_count,
         count(*) filter (where is_message = 0)::int as comment_count,
         count(*)::int as total,
         max(created_at)::bigint as last_at
       from base
       group by identity_key
       order by total desc, last_at desc
       limit $2`,
      [tz, limit],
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
         count(*)::int as total,
         max(created_at)::bigint as last_at
       from base
       group by identity_key`,
      [tz],
    ).catch(() => [] as MomentRow[]),
    siteAvatarMap(),
  ]);

  const merged = new Map<string, {
    author: string;
    email: string;
    comment_count: number;
    message_count: number;
    total: number;
    last_at: number;
  }>();

  for (const row of commentRows) {
    const email = String(row.email || '');
    const current = merged.get(row.identity_key);
    const commentCount = Number(row.comment_count || 0);
    const messageCount = Number(row.message_count || 0);
    if (current) {
      current.comment_count += commentCount;
      current.message_count += messageCount;
      current.total += Number(row.total || 0);
      current.last_at = Math.max(current.last_at, Number(row.last_at || 0));
      if (!current.email && email) current.email = email;
      continue;
    }
    merged.set(row.identity_key, {
      author: String(row.author || ''),
      email,
      comment_count: commentCount,
      message_count: messageCount,
      total: Number(row.total || 0),
      last_at: Number(row.last_at || 0),
    });
  }

  // 说说评论算「评论」：它们同样是读者留下的评论，只是不在文章下面。
  for (const row of momentRows) {
    const email = String(row.email || '');
    const total = Number(row.total || 0);
    if (!total) continue;
    const current = merged.get(row.identity_key);
    if (current) {
      current.comment_count += total;
      current.total += total;
      current.last_at = Math.max(current.last_at, Number(row.last_at || 0));
      continue;
    }
    merged.set(row.identity_key, {
      author: String(row.author || ''),
      email,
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
 * 不设条数上限：当年被设为精选的评论全部列出来（limit 传 0 即不限）。
 */
export async function listFeaturedComments(timeZone = 'Asia/Shanghai', limit = FEATURED_LIMIT) {
  const tz = String(timeZone || 'Asia/Shanghai');
  const capped = Number(limit) > 0 ? Math.floor(Number(limit)) : 0;
  const [rows, siteAvatars] = await Promise.all([
    many<FeaturedRow>(
      `with bounds as (${YEAR_BOUNDS}),
           marked as (
             select c.id, c.author_name, c.author_email, c.content, c.created_at, c.status, c.is_private, c.featured,
                    p.id as post_id, p.title as post_title, p.slug as post_slug, p.type as post_type,
                    p.display_id as post_display_id, p.published_at as post_published_at, p.created_at as post_created_at,
                    case when c.featured_at > 0 then c.featured_at else coalesce(c.updated_at, 0) end as featured_mark
             from ${table('comments')} c
             left join ${table('posts')} p on p.id = c.post_id
           )
       select
         m.id,
         coalesce(m.author_name, '') as author,
         lower(trim(coalesce(m.author_email, ''))) as email,
         m.content,
         m.created_at,
         m.featured_mark as featured_at,
         coalesce(m.post_title, '') as post_title,
         coalesce(m.post_slug, '') as post_slug,
         coalesce(m.post_type, '') as post_type,
         coalesce(m.post_id, 0) as post_id,
         coalesce(m.post_display_id, 0) as post_display_id,
         m.post_published_at,
         coalesce(m.post_created_at, 0) as post_created_at
       from marked m
       cross join bounds b
       where m.status = 'approved'
         and m.featured = true
         and coalesce(m.is_private, false) = false
         and m.featured_mark > 0
         and m.featured_mark >= b.start_at and m.featured_mark < b.end_at
       order by m.featured_mark desc, m.id desc
       ${capped ? 'limit $2' : ''}`,
      capped ? [tz, capped] : [tz],
    ).catch(() => [] as FeaturedRow[]),
    siteAvatarMap(),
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
