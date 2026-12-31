import { config, table } from '../config';
import { commentPagePath } from './guestbook';
import { sql } from '../db/client';
import { exec, many, nowUnix, one } from '../db/helpers';
import { optionValue } from '../db/options';
import { sendConfiguredEmail } from '../email';
import { commentReplyUnsubscribeUrl, isCommentReplyOptedOut } from '../email/comment-reply-unsubscribe';
import { commentReplyEmail, emailSite } from '../email/templates';
import { emailFingerprint, redactEmails } from '../log-redact';
import { normalizeHttpUrl } from '@shared/safe-url';

export type AdminCommentAction = 'approve' | 'delete' | 'spam' | 'trash';

const allowedStatuses = new Set(['approved', 'pending', 'spam', 'trash']);
const editableColumns = new Set(['author_name', 'author_email', 'author_url', 'content', 'featured', 'status']);

function commentIds(input: unknown) {
  if (!Array.isArray(input)) return [];
  return [...new Set(input.map(Number).filter((id) => Number.isInteger(id) && id > 0))].slice(0, 500);
}

function normalizePatch(input: Record<string, unknown>) {
  const patch: Record<string, unknown> = { ...input };
  if (input.author_name !== undefined || input.author !== undefined || input.name !== undefined) {
    patch.author_name = input.author_name ?? input.author ?? input.name;
  }
  if (input.author_email !== undefined || input.email !== undefined) {
    patch.author_email = input.author_email ?? input.email;
  }
  if (input.author_url !== undefined || input.url !== undefined) {
    // 后台编辑也一样：只写域名的补上 https://，免得再存出没协议头的网址。
    patch.author_url = normalizeHttpUrl(input.author_url ?? input.url);
  }
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (editableColumns.has(key)) result[key] = value;
  }
  if (result.status !== undefined && !allowedStatuses.has(String(result.status))) {
    throw new Error('invalid comment status');
  }
  if (result.content !== undefined && !String(result.content).trim()) {
    throw new Error('comment content required');
  }
  return result;
}

async function recountPosts(tx: any, postIds: number[]) {
  if (postIds.length === 0) return;
  await tx.unsafe(
    `update ${table('posts')} p
     set comment_count = (
       select count(*)::int from ${table('comments')} c
       where c.post_id = p.id and c.status = 'approved'
     )
     where p.id = any($1::int[])`,
    [postIds],
  );
}

export async function updateAdminComment(id: number, input: Record<string, unknown>) {
  if (!Number.isInteger(id) || id <= 0) return null;
  const patch = normalizePatch(input);
  return sql.begin(async (tx) => {
    const rows = await tx.unsafe<{ post_id: number }[]>(
      `select post_id from ${table('comments')} where id = $1 for update`,
      [id],
    );
    const row = rows[0];
    if (!row) return null;
    const entries = Object.entries(patch);
    let featuredAt: number | undefined;
    if (entries.length > 0) {
      const sets = entries.map(([key], index) => `${key} = $${index + 1}`);
      const values: Array<string | boolean | number | null> = entries.map(([, value]) => value == null ? null : typeof value === 'boolean' ? value : String(value));
      // 精选的时刻单独记一列：勾上「设为精选」写当下，取消时清零。
      // 精选榜按这个时间排序，也按它算每年 1 月 1 日的清零。
      if (patch.featured !== undefined) {
        const nextFeatured = patch.featured === true || String(patch.featured) === 'true' || String(patch.featured) === '1';
        featuredAt = nextFeatured ? nowUnix() : 0;
        values.push(featuredAt);
        sets.push(`featured_at = $${values.length}`);
      }
      sets.push(`updated_at = extract(epoch from now())::bigint`);
      await tx.unsafe(
        `update ${table('comments')} set ${sets.join(', ')} where id = $${values.length + 1}`,
        [...values, id] as Array<string | boolean | number | null>,
      );
    }
    await recountPosts(tx, [Number(row.post_id)]);
    // 把新的精选时刻回给后台，列表里能立刻显示「哪天被精选的」。
    return featuredAt === undefined ? { id } : { id, featured_at: featuredAt };
  });
}

/**
 * 「按状态批量操作」一次最多处理多少条评论。
 *
 * 这个上限是必要的：一次 update 几千行会把整张表锁住。问题在于原来是
 * `limit 5000` **静默截断** —— 库里有一万条待审评论时，后台点「全部通过」
 * 只处理前五千条，界面上却显示成全部成功，没有任何提示。
 *
 * 现在的做法是：多取一条用来探测是否超限，超了就直接报错，
 * 让操作者明确知道一次处理不完，而不是拿到一个残缺的结果。
 */
const BATCH_ALL_LIMIT = 5000;

async function resolveBatchIds(tx: any, ids: number[], allStatus?: string) {
  if (allStatus && allowedStatuses.has(allStatus)) {
    const rows = await tx.unsafe(
      `select id from ${table('comments')} where status = $1 order by id asc limit ${BATCH_ALL_LIMIT + 1}`,
      [allStatus],
    ) as Array<{ id: number }>;
    if (rows.length > BATCH_ALL_LIMIT) {
      throw new Error(
        `too many comments match status "${allStatus}" (more than ${BATCH_ALL_LIMIT}); narrow the selection first`,
      );
    }
    return rows.map((row) => Number(row.id));
  }
  return ids;
}

export async function batchAdminComments(input: { ids?: unknown; action: AdminCommentAction; allStatus?: string }) {
  const ids = commentIds(input.ids);
  if (!['approve', 'delete', 'spam', 'trash'].includes(input.action)) throw new Error('invalid comment action');
  return sql.begin(async (tx) => {
    const targets = await resolveBatchIds(tx, ids, input.allStatus);
    if (targets.length === 0) return { affected: 0, ids: [] as number[] };

    if (input.action !== 'delete') {
      const nextStatus = input.action === 'approve' ? 'approved' : input.action;
      const rows = await tx.unsafe<{ id: number; post_id: number }[]>(
        `update ${table('comments')}
         set status = $1, updated_at = extract(epoch from now())::bigint
         where id = any($2::int[])
         returning id, post_id`,
        [nextStatus, targets],
      );
      await recountPosts(tx, [...new Set(rows.map((row) => Number(row.post_id)))]);
      return { affected: rows.length, ids: rows.map((row) => Number(row.id)) };
    }

    const rows = await tx.unsafe<{ id: number; post_id: number }[]>(
      `with recursive targets as (
         select id, post_id from ${table('comments')} where id = any($1::int[])
         union
         select c.id, c.post_id from ${table('comments')} c join targets t on c.parent_id = t.id
       )
       select id, post_id from targets`,
      [targets],
    );
    const deleteIds = [...new Set(rows.map((row) => Number(row.id)))];
    if (deleteIds.length > 0) {
      await tx.unsafe(`delete from ${table('comments')} where id = any($1::int[])`, [deleteIds]);
      await recountPosts(tx, [...new Set(rows.map((row) => Number(row.post_id)))]);
    }
    return { affected: deleteIds.length, ids: deleteIds };
  });
}

export async function deleteAdminComment(id: number) {
  return batchAdminComments({ ids: [id], action: 'delete' });
}

export async function approveAdminComment(id: number) {
  return updateAdminComment(id, { status: 'approved' });
}

export async function adminCommentPendingCounts() {
  const [pending, spam] = await Promise.all([
    one<{ count: string }>(`select count(*)::text as count from ${table('comments')} where status = 'pending'`),
    one<{ count: string }>(`select count(*)::text as count from ${table('comments')} where status = 'spam'`),
  ]);
  const pendingCount = Number(pending?.count || 0);
  return { count: pendingCount, pending: pendingCount, spam: Number(spam?.count || 0) };
}

export async function replyToAdminComment(parentId: number, userId: number, input: unknown) {
  if (!Number.isInteger(parentId) || parentId <= 0) throw new Error('无效的评论 ID');
  if (!Number.isInteger(userId) || userId <= 0) throw new Error('无效的用户 ID');
  const body = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const content = String(body.content || '').trim();
  if (!content) throw new Error('回复内容不能为空');
  if ([...content].length > 20_000) throw new Error('回复内容不能超过 20000 字');

  const parent = await one<{
    post_id: number;
    author_name: string;
    author_email: string | null;
    content: string;
    role: string | null;
    created_at: number;
  }>(
    `select c.post_id, c.author_name, c.author_email, c.content, c.created_at, coalesce(u.role,'') as role
     from ${table('comments')} c left join ${table('users')} u on u.id = c.user_id where c.id = $1`,
    [parentId],
  );
  if (!parent) return null;

  const admin = await one<{ email: string; username: string; nickname: string | null }>(
    `select email, username, nickname from ${table('users')} where id = $1`,
    [userId],
  );
  if (!admin) throw new Error('用户不存在');

  const now = nowUnix();
  const rows = await many<{ id: number }>(
    `insert into ${table('comments')}
      (post_id, parent_id, user_id, author_name, author_email, content, status, source, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,'approved','local',$7,$7) returning id`,
    [parent.post_id, parentId, userId, admin.nickname || admin.username || 'Admin', admin.email || '', content, now],
  );
  const id = Number(rows[0]?.id || 0);
  await exec(`update ${table('posts')} set comment_count = comment_count + 1 where id = $1`, [parent.post_id]).catch(() => {});

  return {
    id,
    ...(await notifyCommentReply({
      parent,
      replier: { name: admin.nickname || admin.username || '博主', email: admin.email || '' },
      replyId: id, content, now,
    })),
  };
}

/**
 * 回复通知的发信结果。回给后台，让管理员点完「回复」就知道对方收没收到。
 *
 * 之前这里是 `.catch(() => {})`：成功不记、失败也不记，后台只显示「回复成功」。
 * 邮件到底发没发、为什么没发，事后完全查不出来 —— 这次排查就卡在这上面。
 */
export type ReplyNotifyResult = {
  notified: boolean;
  /** 没发的原因（收件人为空 / 已退订 / 发信报错…），发成功时为空。 */
  notifyReason?: string;
  /** 收件人，只在真的发出去时带上，用于后台提示「已通知 xxx」。 */
  notifiedTo?: string;
};

/**
 * 回复通知。后台的「回复」按钮和前台评论框共用这一份。
 *
 * 回复者用 `replier` 而不是写死管理员：前台回复的多数是游客，互相回复也该
 * 收到通知，不然评论区没法真正对话起来。
 */
export async function notifyCommentReply(args: {
  parent: { post_id: number; author_name: string; author_email: string | null; content: string; role: string | null; created_at: number };
  replier: { name: string; email: string };
  replyId: number;
  content: string;
  now: number;
}): Promise<ReplyNotifyResult> {
  const { parent, replier, replyId, content, now } = args;
  const recipient = String(parent.author_email || '').trim().toLowerCase();
  const replierEmail = String(replier.email || '').trim().toLowerCase();

  if (!recipient) return { notified: false, notifyReason: '对方没有留下邮箱' };
  // 被回复的是博主时不发：博主本来就会收到「新评论」通知，再来一封是重复的
  if (parent.role === 'admin') return { notified: false, notifyReason: '被回复的是管理员自己' };
  if (recipient === replierEmail) return { notified: false, notifyReason: '自己回复自己' };
  if (await isCommentReplyOptedOut(recipient)) return { notified: false, notifyReason: '对方已退订回复通知' };

  try {
    const post = await one<{
      id: number; title: string; slug: string | null; type: string;
      display_id: number | null; published_at: string | null; created_at: number | null; category_slug: string;
    }>(
      `select p.id, p.title, p.slug, p.type, p.display_id, p.published_at, p.created_at,
              coalesce((select m.slug from ${table('relationships')} r join ${table('metas')} m on m.id = r.meta_id
     where r.post_id = p.id and m.type = 'category' order by m.id asc limit 1), '') as category_slug
       from ${table('posts')} p where p.id = $1`, [parent.post_id],
    ).catch(() => null);
    const siteTitle = await optionValue('site_title', 'Utterlog');
    const siteUrl = (await optionValue('site_url', config.appUrl)).replace(/\/+$/, '');
    const postUrl = `${siteUrl}${await commentPagePath(post, parent.post_id, replyId)}`;
    const unsubscribe = await commentReplyUnsubscribeUrl(siteUrl, recipient);
    const site = await emailSite();
    await sendConfiguredEmail(
      recipient,
      `你的评论收到了回复 - ${siteTitle}`,
      commentReplyEmail(site, {
        recipientName: parent.author_name || '你好',
        replierName: replier.name || '访客',
        replierEmail: replier.email || '',
        recipientEmail: recipient,
        originalAt: Number(parent.created_at || 0),
        replyAt: now,
        postTitle: post?.title || '',
        originalContent: String(parent.content || '').slice(0, 300),
        replyContent: content.slice(0, 500),
        postUrl,
        unsubscribeUrl: unsubscribe,
      }),
    );
    return { notified: true, notifiedTo: recipient };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // 落到 journalctl，事后能查是哪封、什么原因。
    // 邮箱不能进日志：journalctl 是系统级日志，root 可读、会被留档。
    // 只留一个不可逆的短标识，报错里的邮箱（SMTP 常把收件人带回来）也一并脱敏。
    console.error(
      `[comment-reply] 通知收件人#${emailFingerprint(recipient)} 失败（评论 #${replyId}）:`,
      redactEmails(message),
    );
    return { notified: false, notifyReason: `发信失败：${message}` };
  }
}
