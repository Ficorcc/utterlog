import { config, table } from '../config';
import { exec, many, nowUnix, one } from '../db/helpers';
import { optionValue, saveOption } from '../db/options';
import { sendConfiguredEmail } from '../email';
import { commentReplyUnsubscribeUrl, isCommentReplyOptedOut } from '../email/comment-reply-unsubscribe';
import { commentReplyEmail, emailSite } from '../email/templates';
import { emailFingerprint, redactEmails } from '../log-redact';
import { avatarCandidates } from './avatar';
import { isBlacklisted } from './comment-blacklist';
import { verifyCommentCaptcha } from './comment-captcha';
import { clearLikeGuard, likeGuardHit, markLikeGuard, PublicWriteError } from './public-write';

export class MomentServiceError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const writableFields = [
  'content',
  'images',
  'location',
  'mood',
  'source',
  'source_id',
  'source_url',
  'visibility',
  'is_pinned',
] as const;

function momentInput(body: Record<string, unknown>) {
  const data: Record<string, unknown> = {};
  for (const field of writableFields) {
    if (Object.prototype.hasOwnProperty.call(body, field)) data[field] = body[field];
  }
  if (Object.prototype.hasOwnProperty.call(data, 'content')) {
    const content = String(data.content || '').trim();
    if (!content) throw new MomentServiceError(400, '内容不能为空');
    data.content = content;
  }
  if (Object.prototype.hasOwnProperty.call(data, 'images')) {
    data.images = Array.isArray(data.images)
      ? data.images.map((item) => String(item || '').trim()).filter(Boolean)
      : [];
  }
  if (Object.prototype.hasOwnProperty.call(data, 'visibility')) {
    const visibility = String(data.visibility || 'public').trim();
    data.visibility = visibility || 'public';
  }
  if (Object.prototype.hasOwnProperty.call(data, 'source')) {
    const source = String(data.source || '').trim();
    data.source = !source || ['local', 'web', 'browser'].includes(source.toLowerCase()) ? '网页' : source;
  }
  return data;
}

async function mergeMomentTag(mood: unknown) {
  const tag = String(mood || '').trim();
  if (!tag) return;
  const current = (await optionValue('moment_tags', '')).split(',').map((item) => item.trim()).filter(Boolean);
  if (!current.includes(tag)) await saveOption('moment_tags', [...current, tag].join(','));
}

export async function getMoment(id: number, authed = false) {
  if (!Number.isInteger(id) || id <= 0) return null;
  const row = await one<Record<string, unknown>>(`select * from ${table('moments')} where id = $1`, [id]);
  if (!row || (!authed && String(row.visibility || 'public') !== 'public')) return null;
  return row;
}

export async function createMoment(body: Record<string, unknown>, userId: number) {
  const data = momentInput(body);
  if (!Object.prototype.hasOwnProperty.call(data, 'content')) throw new MomentServiceError(400, '内容不能为空');
  if (!Object.prototype.hasOwnProperty.call(data, 'source')) data.source = '网页';
  if (!Object.prototype.hasOwnProperty.call(data, 'visibility')) data.visibility = 'public';
  const now = nowUnix();
  const entries = Object.entries({ ...data, author_id: userId, created_at: now, updated_at: now });
  const names = entries.map(([name]) => name);
  const values = entries.map(([, value]) => value ?? null);
  const rows = await many<{ id: number }>(
    `insert into ${table('moments')} (${names.join(', ')}) values (${names.map((_, index) => `$${index + 1}`).join(', ')}) returning id`,
    values,
  );
  const id = Number(rows[0]?.id || 0);
  await mergeMomentTag(data.mood);
  return id;
}

export async function updateMoment(id: number, body: Record<string, unknown>) {
  if (!Number.isInteger(id) || id <= 0) throw new MomentServiceError(400, '无效的说说 ID');
  if (!await getMoment(id, true)) throw new MomentServiceError(404, '说说不存在');
  const data = momentInput(body);
  const entries = Object.entries({ ...data, updated_at: nowUnix() });
  if (entries.length > 0) {
    const sets = entries.map(([name], index) => `${name} = $${index + 1}`);
    await exec(`update ${table('moments')} set ${sets.join(', ')} where id = $${entries.length + 1}`, [
      ...entries.map(([, value]) => value ?? null),
      id,
    ]);
  }
  await mergeMomentTag(data.mood);
  return id;
}

export async function deleteMoment(id: number) {
  if (!Number.isInteger(id) || id <= 0) throw new MomentServiceError(400, '无效的说说 ID');
  if (!await getMoment(id, true)) throw new MomentServiceError(404, '说说不存在');
  await exec(`delete from ${table('moments')} where id = $1`, [id]);
}

export async function toggleMomentLike(id: number, visitorToken: string, ip = '') {
  if (!Number.isInteger(id) || id <= 0) throw new MomentServiceError(400, '无效的说说 ID');
  if (!/^[a-f0-9]{32}$/i.test(visitorToken)) throw new MomentServiceError(400, '无效的点赞标识');

  const moment = await one<{ id: number }>(
    `select id from ${table('moments')} where id = $1 and visibility = 'public'`,
    [id],
  );
  if (!moment) throw new MomentServiceError(404, '说说不存在');

  const removed = await one<{ moment_id: number }>(
    `delete from ${table('moment_likes')} where moment_id = $1 and visitor_token = $2 returning moment_id`,
    [id, visitorToken],
  );
  const guardKey = `moment:${id}:${ip}`;
  let liked = false;
  if (!removed) {
    // 同一个 IP 在短窗口内重复点赞不新增记录：脚本每次换一个新 token 刷赞
    // 也会被这一层挡住。
    if (ip && likeGuardHit(guardKey)) {
      const current = await one<{ count: string }>(
        `select count(*)::text as count from ${table('moment_likes')} where moment_id = $1`,
        [id],
      );
      return { id, liked: false, like_count: Number(current?.count || 0) };
    }
    await exec(
      `insert into ${table('moment_likes')} (moment_id, visitor_token, created_at)
       values ($1, $2, $3) on conflict (moment_id, visitor_token) do nothing`,
      [id, visitorToken, nowUnix()],
    );
    if (ip) markLikeGuard(guardKey);
    liked = true;
  } else if (ip) {
    clearLikeGuard(guardKey);
  }

  const count = await one<{ count: string }>(
    `select count(*)::text as count from ${table('moment_likes')} where moment_id = $1`,
    [id],
  );
  return { id, liked, like_count: Number(count?.count || 0) };
}

// ── 说说评论 ──────────────────────────────────────────────
// 轻量评论区：无嵌套回复。新评论一律待审（status='pending'），
// 前台列表只取 approved，后台列表不过滤状态，所以待审的照样看得见。

export async function listMomentComments(momentId: number) {
  if (!Number.isInteger(momentId) || momentId <= 0) throw new MomentServiceError(400, '无效的说说 ID');
  const rows = await many<Record<string, unknown>>(
    `select mc.id, mc.author_name, mc.author_email, mc.author_url, mc.content, mc.created_at, mc.is_admin,
            coalesce((
              select u.avatar from ${table('users')} u
              where lower(trim(u.email)) = lower(trim(coalesce(mc.author_email,'')))
                and coalesce(u.avatar, '') <> ''
              limit 1
            ), '') as site_avatar
     from ${table('moment_comments')} mc
     where mc.moment_id = $1 and mc.status = 'approved'
     order by mc.created_at asc, mc.id asc
     limit 200`,
    [momentId],
  ).catch(() => []);
  // 邮箱只用来在服务端算头像候选，前台不给（文章评论区同样脱敏）
  return rows.map((row) => ({
    id: row.id,
    author_name: row.author_name,
    author_url: row.author_url,
    content: row.content,
    created_at: row.created_at,
    is_admin: row.is_admin,
    avatar_candidates: avatarCandidates(String(row.author_email || ''), String(row.site_avatar || ''), 64),
  }));
}

function commentAuthorField(value: unknown, label: string, max: number) {
  const text = String(value || '').trim();
  if (text.length > max) throw new MomentServiceError(400, `${label}过长`);
  return text;
}

export async function createMomentComment(
  momentId: number,
  body: Record<string, unknown>,
  visitorId = '',
  options: { isAdmin?: boolean; ip?: string } = {},
) {
  if (!Number.isInteger(momentId) || momentId <= 0) throw new MomentServiceError(400, '无效的说说 ID');
  const exists = await one<{ id: number }>(
    `select id from ${table('moments')} where id = $1`, [momentId],
  ).catch(() => null);
  if (!exists) throw new MomentServiceError(404, '说说不存在');
  const name = commentAuthorField(body.author_name, '昵称', 30);
  if (!name) throw new MomentServiceError(400, '昵称不能为空');
  const email = commentAuthorField(body.author_email, '邮箱', 100);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new MomentServiceError(400, '邮箱格式不正确');
  const url = commentAuthorField(body.author_url, '网址', 200);
  if (url && !/^https?:\/\//i.test(url)) throw new MomentServiceError(400, '网址需以 http(s):// 开头');
  const content = String(body.content || '').trim();
  if (!content) throw new MomentServiceError(400, '评论内容不能为空');
  if (content.length > 1000) throw new MomentServiceError(400, '评论内容过长（最多 1000 字）');
  // 博主徽标只认服务端验证过的管理员身份。
  // 以前是「邮箱与站长一致即博主」，那是匿名接口：随便填一个站长邮箱就能给自己
  // 挂上博主徽标。现在只认路由那边验过管理员会话/令牌的结果。
  const isAdmin = options.isAdmin === true;
  const ip = String(options.ip || '').trim();
  // 2026-12-30：说说评论此前既不要验证码也不查黑名单 —— 站长在后台加的黑名单
  // 只挡文章评论，说说这边照收，等于反垃圾留了个口子。规则与文章评论对齐：
  // 博主本人（服务端验过的管理员）跳过，其余访客先过验证码、再过黑名单。
  if (!isAdmin && !(await verifyCommentCaptcha(body))) {
    throw new PublicWriteError(400, 'CAPTCHA_INVALID', '验证码错误或已过期');
  }
  // 博主自己的回复直接放行。管理员身份是服务端验过的（见路由里的会话校验），
  // 不是访客自己填的邮箱 —— 所以不存在「冒充博主」的问题。
  // 不放行的话：站主要的评论要自己在后台点一次「通过」才见人，
  // 前台的评论数也永远差自己那一条。
  let status = isAdmin ? 'approved' : 'pending';
  if (!isAdmin && await isBlacklisted(name, email, ip, url)) status = 'spam';
  const rows = await many<{ id: number }>(
    `insert into ${table('moment_comments')} (moment_id, author_name, author_email, author_url, content, visitor_id, created_at, is_admin, status, author_ip)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
    [momentId, name, email, url, content, String(visitorId || '').slice(0, 64), nowUnix(), isAdmin, status, ip.slice(0, 64)],
  );
  // 访客的评论显式写成 pending：列的默认值是 approved，靠默认值等于「发出去就公开」。
  return { id: rows[0]?.id || 0, is_admin: isAdmin, status };
}

// ── 说说评论 · 后台管理 ────────────────────────────────────

/**
 * 说说评论的状态集合，与文章评论（services/comments.ts）保持一致：
 * pending 待审核 / approved 已通过 / spam 垃圾 / trash 回收站。
 *
 * 前台的说说列表只取 approved，所以待审的评论在前台既不显示、
 * 也不计入卡片上的评论数 —— 与文章评论的规矩一样。
 */
const allowedMomentCommentStatuses = new Set(['pending', 'approved', 'spam', 'trash']);
const editableMomentCommentFields = new Set(['author_name', 'author_email', 'author_url', 'content', 'status']);

function normalizeMomentCommentPatch(input: Record<string, unknown>) {
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input || {})) {
    if (editableMomentCommentFields.has(key)) patch[key] = value;
  }
  if (patch.status !== undefined && !allowedMomentCommentStatuses.has(String(patch.status))) {
    throw new MomentServiceError(400, '无效的评论状态');
  }
  if (patch.content !== undefined) {
    const content = String(patch.content || '').trim();
    if (!content) throw new MomentServiceError(400, '评论内容不能为空');
    if (content.length > 1000) throw new MomentServiceError(400, '评论内容过长（最多 1000 字）');
    patch.content = content;
  }
  if (patch.author_name !== undefined) {
    const name = String(patch.author_name || '').trim();
    if (!name) throw new MomentServiceError(400, '昵称不能为空');
    if (name.length > 30) throw new MomentServiceError(400, '昵称过长');
    patch.author_name = name;
  }
  if (patch.author_email !== undefined) {
    const email = String(patch.author_email || '').trim();
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new MomentServiceError(400, '邮箱格式不正确');
    patch.author_email = email;
  }
  if (patch.author_url !== undefined) {
    const url = String(patch.author_url || '').trim();
    if (url && !/^https?:\/\//i.test(url)) throw new MomentServiceError(400, '网址需以 http(s):// 开头');
    patch.author_url = url;
  }
  return patch;
}

export async function listMomentCommentsAdmin(params: { page?: number; perPage?: number; search?: string; status?: string } = {}) {
  const page = Math.max(1, params.page || 1);
  const perPage = Math.min(100, Math.max(1, params.perPage || 20));
  const search = String(params.search || '').trim();
  const like = `%${search}%`;
  const status = String(params.status || '').trim();
  const clauses: string[] = [];
  const args: unknown[] = [];
  if (search) {
    args.push(like);
    clauses.push(`(mc.author_name ilike $${args.length} or mc.content ilike $${args.length} or mc.author_email ilike $${args.length})`);
  }
  if (status && status !== 'all' && allowedMomentCommentStatuses.has(status)) {
    args.push(status);
    clauses.push(`mc.status = $${args.length}`);
  }
  const where = clauses.length > 0 ? `where ${clauses.join(' and ')}` : '';
  const total = await one<{ count: string }>(
    `select count(*)::text as count from ${table('moment_comments')} mc ${where}`,
    args,
  ).catch(() => null);
  const rows = await many(
    `select mc.id, mc.author_name, mc.author_email, mc.author_url, mc.content, mc.status,
            mc.is_admin, mc.created_at,
            coalesce((
              select u.avatar from ${table('users')} u
              where lower(trim(u.email)) = lower(trim(coalesce(mc.author_email,'')))
                and coalesce(u.avatar, '') <> ''
              limit 1
            ), '') as site_avatar,
            left(regexp_replace(coalesce(m.content, ''), E'\\s+', ' ', 'g'), 80) as moment_content,
            m.id as moment_id
     from ${table('moment_comments')} mc
     left join ${table('moments')} m on m.id = mc.moment_id
     ${where}
     order by mc.created_at desc, mc.id desc
     limit $${args.length + 1} offset $${args.length + 2}`,
    [...args, perPage, (page - 1) * perPage],
  ).catch(() => []);
  const count = Number(total?.count || 0);
  return {
    data: rows.map((row: any) => ({
      ...row,
      avatar_candidates: avatarCandidates(String(row.author_email || ''), String(row.site_avatar || ''), 64),
    })),
    meta: { total: count, page, per_page: perPage, total_pages: Math.max(1, Math.ceil(count / perPage)) },
  };
}

/**
 * 后台改一条说说评论：内容 / 昵称 / 邮箱 / 网址 / 状态。
 *
 * 表里没有 updated_at 列（说说评论是轻量表），所以只写被改的列。
 */
export async function updateMomentComment(id: number, input: Record<string, unknown>) {
  if (!Number.isInteger(id) || id <= 0) throw new MomentServiceError(400, '无效的评论 ID');
  const patch = normalizeMomentCommentPatch(input);
  const entries = Object.entries(patch);
  if (entries.length > 0) {
    const sets = entries.map(([key], index) => `${key} = $${index + 1}`);
    const values = entries.map(([, value]) => (value == null ? null : String(value)));
    const rows = await many<{ id: number }>(
      `update ${table('moment_comments')} set ${sets.join(', ')} where id = $${values.length + 1} returning id`,
      [...values, id],
    ).catch(() => []);
    if (!rows[0]) throw new MomentServiceError(404, '评论不存在');
  } else {
    const exists = await one<{ id: number }>(
      `select id from ${table('moment_comments')} where id = $1`, [id],
    ).catch(() => null);
    if (!exists) throw new MomentServiceError(404, '评论不存在');
  }
  return { id };
}

/**
 * 后台「通过」一条说说评论。
 *
 * 通过后前台立刻可见：说说的评论数是实时数 approved 条数算出来的，
 * 所以不需要像文章那样回写 posts.comment_count —— 那里是缓存字段，
 * 说说这边是子查询实时算。
 */
export async function approveMomentComment(id: number) {
  return updateMomentComment(id, { status: 'approved' });
}

/**
 * 后台回复一条说说评论。
 *
 * 说说评论没有 parent_id（前台是轻量 @提及，不做嵌套），
 * 所以回复就是「再插一条 is_admin=true 的评论」，内容以 @原昵称 开头，
 * 与前台访客回复的写法一致。
 */
export async function replyToMomentComment(parentId: number, userId: number, input: unknown) {
  if (!Number.isInteger(parentId) || parentId <= 0) throw new MomentServiceError(400, '无效的评论 ID');
  if (!Number.isInteger(userId) || userId <= 0) throw new MomentServiceError(400, '无效的用户 ID');
  const body = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const content = String(body.content || '').trim();
  if (!content) throw new MomentServiceError(400, '回复内容不能为空');
  if (content.length > 1000) throw new MomentServiceError(400, '回复内容过长（最多 1000 字）');

  const parent = await one<{
    moment_id: number; author_name: string; author_email: string | null;
    content: string; created_at: number; is_admin: boolean;
  }>(
    `select moment_id, author_name, author_email, content, created_at, is_admin
     from ${table('moment_comments')} where id = $1`,
    [parentId],
  );
  if (!parent) throw new MomentServiceError(404, '评论不存在');

  const admin = await one<{ email: string; username: string; nickname: string | null }>(
    `select email, username, nickname from ${table('users')} where id = $1`,
    [userId],
  );
  if (!admin) throw new MomentServiceError(400, '用户不存在');

  const adminName = admin.nickname || admin.username || '博主';
  const text = parent.author_name ? `@${parent.author_name} ${content}` : content;
  const now = nowUnix();
  // 博主自己的回复一律 approved：它就是前台要显示的那条。
  const rows = await many<{ id: number }>(
    `insert into ${table('moment_comments')} (moment_id, author_name, author_email, author_url, content, visitor_id, created_at, is_admin, status)
     values ($1, $2, $3, '', $4, '', $5, true, 'approved') returning id`,
    [parent.moment_id, adminName, admin.email || '', text, now],
  );
  const id = Number(rows[0]?.id || 0);
  return {
    id,
    ...(await notifyMomentCommentReply({
      parent,
      replier: { name: adminName, email: admin.email || '' },
      replyId: id,
      content,
      now,
    })),
  };
}

/**
 * 说说评论的回复通知。回给后台，让管理员点完「回复」就知道对方收没收到
 * —— 与文章评论的 notifyCommentReply 同一套语义（退订、收件人为空都照旧）。
 */
async function notifyMomentCommentReply(args: {
  parent: { moment_id: number; author_name: string; author_email: string | null; content: string; created_at: number; is_admin: boolean };
  replier: { name: string; email: string };
  replyId: number;
  content: string;
  now: number;
}): Promise<{ notified: boolean; notifyReason?: string; notifiedTo?: string }> {
  const { parent, replier, replyId, content, now } = args;
  const recipient = String(parent.author_email || '').trim().toLowerCase();
  const replierEmail = String(replier.email || '').trim().toLowerCase();

  if (!recipient) return { notified: false, notifyReason: '对方没有留下邮箱' };
  // 被回复的是博主自己不通知：博主本来就会收到「新评论」通知，再来一封是重复的
  if (parent.is_admin) return { notified: false, notifyReason: '被回复的是管理员自己' };
  if (recipient === replierEmail) return { notified: false, notifyReason: '自己回复自己' };
  if (await isCommentReplyOptedOut(recipient)) return { notified: false, notifyReason: '对方已退订回复通知' };

  try {
    const siteTitle = await optionValue('site_title', 'Utterlog');
    const siteUrl = (await optionValue('site_url', config.appUrl)).replace(/\/+$/, '');
    const moment = await one<{ content: string }>(
      `select content from ${table('moments')} where id = $1`, [parent.moment_id],
    ).catch(() => null);
    // 邮件里没有「文章标题」那个位置，用说说正文的前 40 字顶上，
    // 至少能让收信的人知道回复的是哪条说说。
    const momentTitle = String(moment?.content || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const site = await emailSite();
    await sendConfiguredEmail(
      recipient,
      `你的评论收到了回复 - ${siteTitle}`,
      commentReplyEmail(site, {
        sourceLabel: '说说',
        recipientName: parent.author_name || '你好',
        replierName: replier.name || '博主',
        replierEmail: replier.email || '',
        recipientEmail: recipient,
        originalAt: Number(parent.created_at || 0),
        replyAt: now,
        postTitle: momentTitle || '说说',
        originalContent: String(parent.content || '').slice(0, 300),
        replyContent: content.slice(0, 500),
        postUrl: `${siteUrl}/moments`,
        unsubscribeUrl: await commentReplyUnsubscribeUrl(siteUrl, recipient),
      }),
    );
    return { notified: true, notifiedTo: recipient };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(
      `[moment-comment-reply] 通知收件人#${emailFingerprint(recipient)} 失败（说说评论 #${replyId}）:`,
      redactEmails(message),
    );
    return { notified: false, notifyReason: `发信失败：${message}` };
  }
}

export async function deleteMomentComment(id: number) {
  if (!Number.isInteger(id) || id <= 0) throw new MomentServiceError(400, '无效的评论 ID');
  const rows = await many<{ id: number }>(
    `delete from ${table('moment_comments')} where id = $1 returning id`, [id],
  ).catch(() => []);
  if (!rows[0]) throw new MomentServiceError(404, '评论不存在');
  return { id: rows[0].id };
}
