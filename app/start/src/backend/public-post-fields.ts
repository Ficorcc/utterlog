import { createHash } from 'node:crypto';

/**
 * 公开响应的字段白名单 + 共享纯函数。
 *
 * 单独成文件有两个原因：
 *   1. 它是纯数据，没有副作用 —— 回归测试可以直接 import，不用把数据库
 *      客户端那一套也拉起来。
 *   2. 「列表页到底该带哪些字段」是一条**契约**：前端哪一处读了哪个字段，
 *      这里就得有那一列。审计报告 AUDIT-2026-12-13.md 里有完整的字段盘点。
 *
 * 这里同时放两个「多处重复、各写各的」纯函数（Markdown 摘要、Gravatar
 * 地址）：它们没有任何依赖，放在这个叶子模块里，后端任何一处都能直接
 * import，不会绕成环。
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

/**
 * 公开接口（匿名访客）要查的列。
 *
 * 列表页早就换成白名单了（`SUMMARY_POST_COLUMNS`），但公开 REST 接口
 * `GET /api/v1/posts` 与搜索页 SSR 走的是 `select p.*` —— 整行查出来再逐个
 * delete，于是**同步来源标识**（source_site_uuid / source_type / source_id）
 * 跟着每个文章对象进了响应体（审计实测 39 篇带 site uuid）。
 *
 * 那三列属于内部元数据：它们说明「这一篇是从哪个站点同步来的」，对访客
 * 没有价值，却泄露了本机站点标识与同步拓扑。管理员仍然要看得见（后台排查
 * 同步来源要用），所以管理员那条路继续用 `p.*`。
 */
export const PUBLIC_POST_COLUMNS = [
  'p.id', 'p.title', 'p.slug', 'p.display_id', 'p.type', 'p.status',
  'p.published_at', 'p.created_at', 'p.updated_at', 'p.cover_url', 'p.excerpt', 'p.ai_summary',
  'p.comment_count', 'p.view_count', 'p.meta',
] as const;

/**
 * 公开接口也要能派生摘要（excerpt 与 ai_summary 都为空时，摘要原本是从
 * 正文派生的），所以同样取一小段正文片段 —— 取完照旧被 sanitize 删掉，
 * 不会进响应体。
 */
export const PUBLIC_EXCERPT_SOURCE = `case when coalesce(p.excerpt, '') = '' and coalesce(p.ai_summary, '') = ''
  then left(p.content, 8000) else null end as content`;

/**
 * 站点同步来源标识：内部元数据，不给匿名访客。
 *
 * 这三列在 posts / comments / metas / media / links 五张表上都有。评论侧
 * 早就按「匿名置空、管理员保留」处理过（`public-read.ts` 的
 * `ANONYMOUS_COMMENT_REDACTIONS`），内容侧却一直漏着 —— 这里补上同一套口径。
 */
export const SITE_ORIGIN_FIELDS = ['source_site_uuid', 'source_type', 'source_id'] as const;

/**
 * 抹掉一行里的同步来源标识。
 *
 * `keep` 为真时原样返回（管理员要看得见同步来源）。不改动入参。
 */
export function stripSiteOrigin<T extends Record<string, unknown>>(row: T, keep = false): T {
  if (keep) return row;
  const next = { ...row } as Record<string, unknown>;
  for (const field of SITE_ORIGIN_FIELDS) delete next[field];
  return next as T;
}

/** 批量抹掉。 */
export function stripSiteOriginList<T extends Record<string, unknown>>(rows: T[], keep = false): T[] {
  return keep ? rows : rows.map((row) => stripSiteOrigin(row));
}

/**
 * 公开接口（匿名访客）能拿到的分类 / 标签列。
 *
 * 分类标签接口以前是整行 15 列直出（实测 248 条标签 = 61,672 字节，其中
 * 8 个字段全是 null）：SEO 三列、同步来源三列、order_num、parent_id、
 * created_at / updated_at，公开页面一处都不读。
 *
 * 留下的每一列都对应前台一处真实的读取：
 *   id / name / slug —— 列表项、链接（/tags/%slug%）、标签云的名字
 *   type             —— 分类与标签的区分
 *   icon / color     —— 分类卡片的图标与配色
 *   count            —— 标签云按数量排大小、分类卡片显示「N 篇」
 *   description      —— 分类卡片下面那行说明文字
 */
export const PUBLIC_META_COLUMNS = [
  'id', 'name', 'slug', 'type', 'icon', 'color', 'count', 'description',
] as const;

/**
 * 文章详情页要查的列。
 *
 * 详情页以前是 `select *` —— 整行查出来，再在 sanitizePostForResponse 里
 * 把 embedding 删掉。生产库里 embedding 目前非空行数是 0，所以当下没有
 * 实际开销；但 1536 维向量一旦启用，每篇文章详情都会白白多传一份
 * 十几 KB 的浮点数组。
 *
 * 详情页真正要读的：正文 content、封面、日期、计数、meta、作者。
 * 不要的：embedding（站内语义检索用）、ai_questions（AI 对话专用）、
 * seo_* / canonical_url / password（后台与 SEO 插件用）、template /
 * pinned / allow_comment / deleted_at（内部字段）。
 *
 * 同步来源三列（source_*）也不在列单里：它们是内部溯源信息，匿名访客
 * 不该看到（管理员那条路仍然走整行，排查同步来源要用）。
 */
export const DETAIL_POST_COLUMNS = [
  'p.id', 'p.title', 'p.slug', 'p.display_id', 'p.type', 'p.status',
  'p.published_at', 'p.created_at', 'p.updated_at', 'p.cover_url',
  'p.excerpt', 'p.ai_summary', 'p.content', 'p.comment_count', 'p.view_count',
  'p.word_count', 'p.meta', 'p.author_id',
] as const;

/**
 * 正文 → 纯文本摘要。
 *
 * 摘要兜底用的：excerpt 与 ai_summary 都为空时，摘要原本是从正文派生的。
 * 这段逻辑以前在 public-read.ts 与 services/posts.ts 各写一份，两边逐字
 * 相同 —— 改一处忘另一处，两条链路的摘要就会不一样。合并到这一处。
 */
export function stripMarkdownExcerpt(content: string, maxLen = 200) {
  let text = String(content || '');
  while (text.includes('```')) {
    const start = text.indexOf('```');
    const end = text.indexOf('```', start + 3);
    if (end < 0) {
      text = text.slice(0, start);
      break;
    }
    text = `${text.slice(0, start)}${text.slice(end + 3)}`;
  }
  text = text
    .replace(/!\[[^\]]*]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
    .replace(/[*_~`]/g, '');
  text = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && !line.startsWith('---') && !line.startsWith('>'))
    .join(' ')
    .trim();
  return [...text].slice(0, maxLen).join('');
}

/**
 * Gravatar 头像地址。
 *
 * 走 gravatar.bluecdn.com 镜像 —— 与全站其它地方（评论头像、邮件模板）
 * 一致，国内直连 gravatar.com 会卡住。
 *
 * 以前 tracking.ts 与 analytics.ts 各写一份，两边一模一样；合并到这一处，
 * 免得以后改镜像域名只改一边。
 */
export function gravatarUrl(email: string, size = 256) {
  const normalized = String(email || '').trim().toLowerCase();
  return normalized
    ? `https://gravatar.bluecdn.com/avatar/${createHash('md5').update(normalized).digest('hex')}?s=${size}&d=mp`
    : '';
}
