import { table } from '../config';
import { sql } from '../db/client';
import { optionValue } from '../db/options';
import { postPath } from './posts';

// A published, non-article post gives the guestbook its own comment thread.
// Its type keeps it out of post archives, feeds, search and article counts,
// and its display_id stays 0 — 留言板不占编号，文章编号从 1 开始连续排。
export const GUESTBOOK_THREAD_SLUG = 'utterlog-system-guestbook-thread';

export async function guestbookThread() {
  const posts = table('posts');
  const existing = await sql.unsafe<{ id: number; comment_count: number }[]>(
    `select id, comment_count from ${posts} where slug = $1 and type = 'guestbook' and deleted_at = 0 limit 1`,
    [GUESTBOOK_THREAD_SLUG],
  );
  if (existing[0]) return existing[0];

  return sql.begin(async (tx) => {
    // Match the positive IDs used by the public comments API, and serialize
    // first-time visits so simultaneous requests never create two threads.
    await tx.unsafe(`lock table ${posts} in share row exclusive mode`);
    const rows = await tx.unsafe<{ id: number; comment_count: number; type: string }[]>(
      `select id, comment_count, type from ${posts} where slug = $1 and deleted_at = 0 limit 1`,
      [GUESTBOOK_THREAD_SLUG],
    );
    if (rows[0]) {
      if (rows[0].type !== 'guestbook') throw new Error('Guestbook thread slug is already in use');
      return rows[0];
    }

    const owner = await tx.unsafe<{ id: number }[]>(
      `select id from ${table('users')} order by (role = 'admin') desc, id asc limit 1`,
    );
    if (!owner[0]) throw new Error('Guestbook requires a site owner');
    const next = await tx.unsafe<{ id: number }[]>(
      `select (coalesce(max(id), 0) + 1)::int as id from ${posts} where id > 0`,
    );
    const id = Number(next[0]?.id || 1);
    const now = Math.floor(Date.now() / 1000);
    await tx.unsafe(
      `insert into ${posts}
        (id, title, slug, content, author_id, status, type, display_id, allow_comment, created_at, updated_at)
       values ($1, '留言板', $2, '', $3, 'publish', 'guestbook', 0, true, $4, $4)`,
      [id, GUESTBOOK_THREAD_SLUG, owner[0].id, now],
    );
    await tx.unsafe(
      `select setval(pg_get_serial_sequence($1, 'id'), greatest((select coalesce(max(id), 1) from ${posts} where id > 0), 1), true)`,
      [posts],
    );
    return { id, comment_count: 0 };
  });
}

/**
 * 评论所在的文章链接。
 *
 * 走后台的「固定链接结构」（默认 /posts/%postname%，本站是 /archives/%display_id%），
 * 与前台 buildPermalink、后端 postPath 同一套 token 约定 —— 早先这里写死
 * `/posts/${slug}`，中文标题的老数据 slug 存的是百分号编码（情绪 → %e6%83%85%e7%bb%aa），
 * 拼出来的链接直接 404，回复通知邮件里的「查看回复」点开就是死链。
 */
export async function commentPagePath(
  post: {
    type?: string | null;
    slug?: string | null;
    id?: number;
    display_id?: number | null;
    published_at?: string | number | null;
    created_at?: string | number | null;
    category_slug?: string | null;
  } | null,
  postId: number,
  commentId: number,
) {
  if (post?.type === 'guestbook') return `/guestbook#comment-${commentId}`;
  const [structure, timeZone] = await Promise.all([
    optionValue('permalink_structure', '/posts/%postname%'),
    optionValue('site_timezone', 'Asia/Shanghai'),
  ]);
  const path = postPath({
    id: post?.id ?? postId,
    slug: post?.slug,
    display_id: post?.display_id,
    published_at: post?.published_at,
    created_at: post?.created_at,
    category_slug: post?.category_slug,
  }, structure, timeZone);
  return `${path}#comment-${commentId}`;
}

/**
 * 留言板概览：留言人数与最近一条留言的时间。
 *
 * 原主题 guestbook.php 的「位留言者 / 最近留言」两格统计来自 Typecho 表，
 * 这里换成 Utterlog 的 comments 表：同一个人按昵称 → 邮箱 → IP 依次去重。
 */
export async function guestbookStats(postId: number) {
  const rows = await sql
    .unsafe<{ authors: string; last_at: string | null }[]>(
      `select count(distinct coalesce(nullif(author_name, ''), nullif(coalesce(author_email, ''), ''), author_ip::text))::text as authors,
              max(created_at)::text as last_at
         from ${table('comments')}
        where post_id = $1 and status = 'approved'`,
      [postId],
    )
    .catch(() => [] as { authors: string; last_at: string | null }[]);
  return {
    authors: Number(rows[0]?.authors || 0),
    lastAt: Number(rows[0]?.last_at || 0),
  };
}
