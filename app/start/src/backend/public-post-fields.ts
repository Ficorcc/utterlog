/**
 * 列表场景的字段白名单。
 *
 * 单独成文件有两个原因：
 *   1. 它是纯数据，没有副作用 —— 回归测试可以直接 import，不用把数据库
 *      客户端那一套也拉起来。
 *   2. 「列表页到底该带哪些字段」是一条**契约**：前端哪一处读了哪个字段，
 *      这里就得有那一列。审计报告 AUDIT-2026-12-13.md 里有完整的字段盘点。
 */

/**
 * 列表场景要查的列。
 *
 * 之前是 `select p.*` —— 整行查出来，再在 sanitizePostForResponse 里逐个
 * delete。结果是每个文章对象都带着二十多个字段进了 SSR 的注水载荷，其中
 * 包括**列表页根本不读**的东西：embedding（1536 维向量）、正文 content、
 * ai_questions、SEO 字段、template、pinned、allow_comment、deleted_at …
 * 归档页实测 268KB 的注水载荷，大头就是这些。
 *
 * 每一列都对应前端一处真实的读取：
 *   id / title / slug / display_id  —— 列表项与链接（permalink 用 slug + display_id）
 *   type / status                   —— 类型与状态（影视页按 type 过滤、后台概览读 status）
 *   published_at / created_at       —— 显示日期
 *   cover_url / excerpt             —— 封面与摘要
 *   comment_count / view_count      —— 计数
 *   meta                            —— 影视页要 meta.year / meta.region
 *   ai_summary                      —— 会被折进 excerpt
 *
 * 刻意**没有** password_protected：生产库里根本没这一列（代码在读、库里没有，
 * 读到的永远是 undefined），写进 SELECT 反而会让整条查询报错。
 */
export const SUMMARY_POST_COLUMNS = [
  'p.id', 'p.title', 'p.slug', 'p.display_id', 'p.type', 'p.status',
  'p.published_at', 'p.created_at', 'p.cover_url', 'p.excerpt', 'p.ai_summary',
  'p.comment_count', 'p.view_count', 'p.meta',
] as const;

/**
 * 摘要兜底要用的正文片段。
 *
 * excerpt 为空、ai_summary 也为空时，摘要原本是从正文派生的（见
 * sanitizePostForResponse）。列表模式不查整篇正文，但派生摘要总得有原料 ——
 * 这里只在**真的需要派生**的那几篇上截一段（实测全站只有 1 篇），
 * 派生完 content 照旧被 delete，不会进响应体。
 */
export const SUMMARY_EXCERPT_SOURCE = `case when coalesce(p.excerpt, '') = '' and coalesce(p.ai_summary, '') = ''
  then left(p.content, 8000) else null end as content`;

/** 列表场景挂的分类字段：前端只读这五个。 */
export const SUMMARY_CATEGORY_FIELDS = ['m.id', 'm.name', 'm.slug', 'm.icon', 'm.type'] as const;
