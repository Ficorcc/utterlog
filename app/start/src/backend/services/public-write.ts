import { z } from 'zod';
import { table } from '../config';
import { exec, many, nowUnix, one } from '../db/helpers';
import { isSafeHttpUrl } from '@shared/safe-url';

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
  visitor_id: z.string().trim().min(1),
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

export async function editVisitorComment(id: number, input: unknown) {
  if (!Number.isInteger(id) || id <= 0) throw new PublicWriteError(400, 'BAD_REQUEST', '无效的评论 ID');
  const parsed = visitorCommentEditSchema.safeParse(input);
  if (!parsed.success) validationError(parsed.error);
  const row = await one<{ visitor_id: string; created_at: number }>(
    `select coalesce(visitor_id,'') as visitor_id, created_at from ${table('comments')} where id = $1`, [id],
  ).catch(() => null);
  if (!row) throw new PublicWriteError(404, 'NOT_FOUND', '评论不存在');
  if (row.visitor_id !== parsed.data.visitor_id) throw new PublicWriteError(403, 'FORBIDDEN', '无权编辑此评论');
  if (nowUnix() - Number(row.created_at || 0) > 60) throw new PublicWriteError(403, 'EXPIRED', '编辑时间已过期');
  await exec(`update ${table('comments')} set content = $1, updated_at = $2 where id = $3`, [parsed.data.content, nowUnix(), id]);
  return { id };
}
