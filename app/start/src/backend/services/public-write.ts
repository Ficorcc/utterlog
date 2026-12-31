import { z } from 'zod';
import { table } from '../config';
import { exec, many, nowUnix, one } from '../db/helpers';
import { isSafeHttpUrl } from '@shared/safe-url';
import { commentOwnerHash, signValue, timingSafeEqualString } from './visitor-identity';

/** 访客标识的签名在 visitor-identity 里，与「老访客免审」用的是同一套。 */
export { commentOwnerHash };

export class PublicWriteError extends Error {
  constructor(public readonly status: 400 | 403 | 404 | 413, public readonly code: string, message: string) {
    super(message);
  }
}

/**
 * 必填的 http/https 链接。
 *
 * 以前这里是 z.string().url() —— zod 的 .url() 只校验「是不是一个合法 URL」，
 * **不校验协议**，所以 `javascript:alert(1)`、`data:text/html,<script>…`、
 * `vbscript:…` 全都会被放行。这些值会原样进库，再被后台与前台渲染成
 * `<a href>`：后台在待审列表里点一下，就是在后台自己的 origin 上执行脚本，
 * 而后台的 access token 就明文躺在 localStorage 里。
 *
 * 现在换成协议白名单，只收 http/https。
 */
const requiredHttpUrl = (max: number) =>
  z.string().trim().max(max).refine(isSafeHttpUrl, '只允许 http/https 链接');

/** 可选的 http/https 链接：允许留空（'' 或不填），填了就必须是 http/https。 */
const optionalHttpUrl = (max: number) =>
  z.union([
    z.literal(''),
    z.string().trim().max(max).refine(isSafeHttpUrl, '只允许 http/https 链接'),
  ]).optional();

const linkApplicationSchema = z.object({
  name: z.string().trim().min(1).max(150),
  url: requiredHttpUrl(500),
  description: z.string().trim().max(500).optional(),
  // logo 与 avatar 以前连 URL 格式都不要求（只有 .max(500)），任何字符串都能
  // 进来，现在和 url 用同一套协议白名单。
  logo: optionalHttpUrl(500),
  avatar: optionalHttpUrl(500),
  rss_url: optionalHttpUrl(500),
  email: z.string().trim().email().max(150).optional().or(z.literal('')),
});

const visitorCommentEditSchema = z.object({
  content: z.string().trim().min(5, '评论内容至少 5 个字').max(20_000),
});

function validationError(error: z.ZodError): never {
  throw new PublicWriteError(400, 'VALIDATION_ERROR', error.issues[0]?.message || '参数错误');
}

export async function applyForLink(input: unknown) {
  const parsed = linkApplicationSchema.safeParse(input);
  if (!parsed.success) validationError(parsed.error);
  const body = parsed.data;
  const existing = await one<{ id: number }>(
    `select id from ${table('links')} where lower(url) = lower($1) limit 1`, [body.url],
  ).catch(() => null);
  if (existing) throw new PublicWriteError(400, 'LINK_ALREADY_EXISTS', '该站点已经提交过友链申请');
  const now = nowUnix();
  const rows = await many<{ id: number }>(
    `insert into ${table('links')}
      (name, url, description, logo, email, rss_url, status, rel, group_name, order_num, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,0,'noopener','default',0,$7,$7) returning id`,
    [body.name, body.url, body.description || '', body.logo || body.avatar || '', body.email || '', body.rss_url || '', now],
  );
  return { received: true, id: rows[0]?.id };
}

// ── 匿名评论编辑的归属凭证 ─────────────────────────────────
//
// 归属凭证以前是客户端自报的 visitor_id：谁猜到（或拿到）这个值，谁就能改这条
// 评论。现在改成服务端签发的 HttpOnly Cookie：Cookie 里带的是访客标识的哈希
// 加服务端签名，客户端拿不到原值，也伪造不出别的评论的凭证。
// 凭证在发表评论时就下发（见 createPublicComment），编辑时只认它。

/**
 * 归属凭证的签名密钥与访客标识签名共用（见 visitor-identity）。
 * 生产环境由 assertSecureConfig 保证 JWT_SECRET 非空。
 */
export const EDIT_WINDOW_SECONDS = 60;

export function commentOwnerCookieName(commentId: number) {
  return `utterlog_comment_owner_${commentId}`;
}

/** 签发一枚绑定「评论 + 访客」的归属凭证。 */
export function issueCommentOwnerCookie(commentId: number, visitorId: string) {
  const payload = Buffer.from(JSON.stringify({
    cid: commentId,
    vh: commentOwnerHash(visitorId),
    exp: nowUnix() + 30 * 86400,
  })).toString('base64url');
  return `${payload}.${signValue(payload)}`;
}

function cookieValue(request: Request, name: string) {
  const cookie = request.headers.get('cookie') || '';
  return cookie.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1) || '';
}

/** 读并验签归属凭证；签名不对、过期、对不上评论号都当没有。 */
export function readCommentOwnerCookie(request: Request, commentId: number): { ownerHash: string } | null {
  const raw = cookieValue(request, commentOwnerCookieName(commentId));
  if (!raw) return null;
  const dot = raw.lastIndexOf('.');
  if (dot <= 0) return null;
  const payload = raw.slice(0, dot);
  const signature = raw.slice(dot + 1);
  if (!timingSafeEqualString(signature, signValue(payload))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (Number(data.cid) !== commentId) return null;
    if (Number(data.exp || 0) < nowUnix()) return null;
    const ownerHash = String(data.vh || '');
    return ownerHash ? { ownerHash } : null;
  } catch {
    return null;
  }
}

/**
 * 读取请求里所有「评论归属凭证」Cookie（utterlog_comment_owner_<id>），
 * 验签后返回 { 评论 id: visitor 哈希 }。私密评论遮罩用它判断是不是作者本人，
 * 不再信任客户端 query 里自报的 visitor_id。
 */
export function readAllCommentOwnerHashes(request: Request): Record<number, string> {
  const out: Record<number, string> = {};
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    const prefix = 'utterlog_comment_owner_';
    if (!trimmed.startsWith(prefix)) continue;
    const id = Number(trimmed.slice(prefix.length, trimmed.indexOf('=') >= 0 ? trimmed.indexOf('=') : undefined));
    if (!Number.isInteger(id) || id <= 0) continue;
    const owner = readCommentOwnerCookie(request, id);
    if (owner?.ownerHash) out[id] = owner.ownerHash;
  }
  return out;
}

export type VisitorCommentEditOptions = {
  /** 服务端 Cookie 里的归属凭证哈希（已验签）。 */
  cookieOwnerHash?: string;
};

export async function editVisitorComment(id: number, input: unknown, options: VisitorCommentEditOptions = {}) {
  if (!Number.isInteger(id) || id <= 0) throw new PublicWriteError(400, 'BAD_REQUEST', '无效的评论 ID');
  const body = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const parsed = visitorCommentEditSchema.safeParse({ content: body.content });
  if (!parsed.success) validationError(parsed.error);
  const row = await one<{ visitor_id: string; created_at: number; updated_at: number }>(
    `select coalesce(visitor_id,'') as visitor_id, created_at, coalesce(updated_at, created_at) as updated_at
     from ${table('comments')} where id = $1`, [id],
  ).catch(() => null);
  if (!row) throw new PublicWriteError(404, 'NOT_FOUND', '评论不存在');

  // 只认服务端签发的凭证。请求体里自报的 visitor_id 一律不算 ——
  // 那是客户端自称的，谁报对了就能改别人的评论。
  // 凭证在发表评论时就下发（见 createPublicComment），作者本人照常能改。
  const owner = String(row.visitor_id || '');
  const cookieOk = Boolean(options.cookieOwnerHash) && owner !== '' && options.cookieOwnerHash === commentOwnerHash(owner);
  if (!cookieOk) throw new PublicWriteError(403, 'FORBIDDEN', '无权编辑此评论');

  // 窗口从「上一次编辑」起算，而不是从发布起算 —— 否则改过一次就再也改不了。
  const deadline = Number(row.updated_at || row.created_at || 0) + EDIT_WINDOW_SECONDS;
  if (nowUnix() > deadline) throw new PublicWriteError(403, 'EXPIRED', '编辑时间已过期');

  await exec(`update ${table('comments')} set content = $1, updated_at = $2 where id = $3`, [parsed.data.content, nowUnix(), id]);
  return { id };
}

// ── 点赞短窗口去重 ────────────────────────────────────────
//
// 点赞表的主键是（内容 id + 访客 token）。脚本每次都不带 Cookie，服务端就得
// 每次现造一个 token，于是每次请求都插一行新记录 —— 点赞数能被刷上去，
// 表里也全是垃圾行。
//
// 限流能压住请求频率，但压不住「同一个 IP 每 10 秒插一行」。这里再加一层：
// 同一个 IP 对同一条内容在短窗口内重复点赞不再新增记录。

/** 点赞去重窗口（毫秒）。 */
export const LIKE_GUARD_WINDOW_MS = 10_000;

const likeGuards = new Map<string, number>();

/**
 * 去重表最多留多少条。
 *
 * 之前的写法是「不到 2000 条就不清理」：一旦表里塞满 2000 条**全是新鲜的**
 * 记录，清理逻辑一次也不会触发，表就无限涨下去 —— 每次点赞请求都往里写一条，
 * 这是个不需要鉴权就能把内存撑爆的口子。
 */
const LIKE_GUARD_MAX_ENTRIES = 2000;

function purgeLikeGuards(now: number) {
  if (likeGuards.size < LIKE_GUARD_MAX_ENTRIES) return;
  // 先删过期的
  for (const [key, at] of likeGuards) {
    if (now - at >= LIKE_GUARD_WINDOW_MS) likeGuards.delete(key);
  }
  // 还超上限就丢最老的。Map 按插入顺序迭代，最早写入的排在最前面。
  while (likeGuards.size > LIKE_GUARD_MAX_ENTRIES) {
    const oldest = likeGuards.keys().next();
    if (oldest.done) break;
    likeGuards.delete(oldest.value);
  }
}

/** 这个 key 在短窗口内是否刚发生过点赞写入。 */
export function likeGuardHit(key: string, windowMs = LIKE_GUARD_WINDOW_MS): boolean {
  const at = likeGuards.get(key);
  if (at === undefined) return false;
  if (Date.now() - at >= windowMs) {
    likeGuards.delete(key);
    return false;
  }
  return true;
}

/** 记一次点赞写入。 */
export function markLikeGuard(key: string, windowMs = LIKE_GUARD_WINDOW_MS): void {
  const now = Date.now();
  purgeLikeGuards(now);
  likeGuards.set(key, now);
}

/** 取消点赞时清掉记录，否则「点赞 → 取消 → 再点赞」会被自己的去重挡住。 */
export function clearLikeGuard(key: string): void {
  likeGuards.delete(key);
}

/** 供测试用：清空去重记录。 */
export function resetLikeGuards(): void {
  likeGuards.clear();
}
