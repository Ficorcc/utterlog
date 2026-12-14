import { table } from '../config';
import { exec, many, nowUnix, one } from '../db/helpers';
import { assertPublicHttpUrl } from '../http/public-url';

async function activeEmbeddingProvider() {
  return one<Record<string, unknown>>(
    `select * from ${table('ai_providers')} where type = 'embedding' and is_active = true order by is_default desc, sort_order asc, id asc limit 1`,
  ).catch(() => null);
}

async function logAiEvent(provider: Record<string, unknown> | null, action: string, status: string, message: string, metadata: Record<string, unknown> = {}) {
  const usage = ((metadata.usage || metadata.tokens) && typeof (metadata.usage || metadata.tokens) === 'object')
    ? (metadata.usage || metadata.tokens) as Record<string, unknown>
    : {};
  const tokenValue = (value: unknown) => {
    const count = Number(value || 0);
    return Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
  };
  const promptTokens = tokenValue(usage.prompt_tokens ?? usage.input_tokens);
  const completionTokens = tokenValue(usage.completion_tokens ?? usage.output_tokens);
  const totalTokens = tokenValue(usage.total_tokens) || promptTokens + completionTokens;
  await exec(
    `insert into ${table('ai_logs')} (user_id, provider, model, action, prompt_tokens, completion_tokens, total_tokens, status, message, metadata, created_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)`,
    [null, provider?.slug || provider?.name || '', provider?.model || '', action, promptTokens, completionTokens,
      totalTokens, status, message.slice(0, 1000), JSON.stringify(metadata), nowUnix()],
  ).catch(() => {});
}

/**
 * embedding 向量的进程内缓存。
 *
 * embedding 是**付费**的：一次调用一次钱。搜索页每被访问一次就调一次
 * 付费 API（而且以前是无条件调，不管关键词有没有命中），等于把一个免费的
 * 搜索接口变成按流量计费的服务。
 *
 * 缓存键是归一化后的查询词（去首尾空白 + 折叠内部空白 + 转小写），
 * TTL 24 小时 —— 同一个词一天内没必要算两遍向量，向量本身也不会过期。
 */
const EMBEDDING_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const EMBEDDING_CACHE_MAX = 200;

type EmbeddingCacheEntry = { vector: string; expiresAt: number };

const embeddingCache = new Map<string, EmbeddingCacheEntry>();

function embeddingCacheKey(text: string) {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

function embeddingCacheGet(key: string) {
  const hit = embeddingCache.get(key);
  if (!hit) return '';
  if (hit.expiresAt <= Date.now()) {
    embeddingCache.delete(key);
    return '';
  }
  return hit.vector;
}

function embeddingCacheSet(key: string, vector: string) {
  if (embeddingCache.size >= EMBEDDING_CACHE_MAX) {
    const oldest = embeddingCache.keys().next();
    if (!oldest.done) embeddingCache.delete(oldest.value);
  }
  embeddingCache.set(key, { vector, expiresAt: Date.now() + EMBEDDING_CACHE_TTL_MS });
}

/** 供测试用：清空 embedding 缓存。 */
export function resetEmbeddingCache() {
  embeddingCache.clear();
}

/**
 * 出网请求的超时上限。
 *
 * provider 配置里的 timeout 是可配的，但没有上限：填 600 就是 10 分钟。
 * 搜索页等不了那么久，超时上限压在 15 秒。
 */
const EMBEDDING_TIMEOUT_CAP_MS = 15_000;

/**
 * 调 embedding 服务拿向量。
 *
 * 两道防护：
 *   1. 出网校验（assertPublicHttpUrl）—— provider 的 endpoint 是后台配的，
 *      但配错就可能指向内网地址；校验不过一个请求都不发。
 *   2. 超时上限 —— 超过上限直接放弃，搜索退回关键词结果。
 */
async function requestEmbedding(provider: Record<string, unknown>, text: string) {
  const endpoint = String(provider.endpoint || '').trim();
  const model = String(provider.model || '').trim();
  const apiKey = String(provider.api_key || '').trim();
  if (!endpoint || !model || !apiKey) return null;
  try {
    await assertPublicHttpUrl(endpoint);
  } catch {
    // 地址不合法（内网 / 解析不了 / 不是 http）—— 不发请求。
    await logAiEvent(provider, 'search-embedding', 'error', 'embedding provider endpoint is not allowed');
    return null;
  }
  const timeoutMs = Math.min(Math.max(5_000, Number(provider.timeout || 30) * 1000), EMBEDDING_TIMEOUT_CAP_MS);
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, input: text }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const payload: any = await response.json().catch(() => ({}));
  if (!response.ok || payload.error) {
    const message = payload.error?.message || payload.error || `HTTP ${response.status}`;
    await logAiEvent(provider, 'search-embedding', 'error', String(message));
    return null;
  }
  const embedding = payload.data?.[0]?.embedding || payload.embedding;
  if (!Array.isArray(embedding) || embedding.length === 0) return null;
  await logAiEvent(provider, 'search-embedding', 'success', `embedding:${embedding.length}`, { tokens: payload.usage || {} });
  const values = embedding.map((value: unknown) => Number(value)).filter((value: number) => Number.isFinite(value));
  return values.length ? `[${values.join(',')}]` : null;
}

/**
 * 关键词搜不到时才会走的语义搜索。
 *
 * 缓存命中 → 直接返回向量，**不写 ai_logs**（没有真的调用付费 API，
 * 写一行日志只会让「AI 调用量」这个指标虚高）。
 */
async function searchEmbedding(text: string) {
  const key = embeddingCacheKey(text);
  const cached = embeddingCacheGet(key);
  if (cached) return cached;
  const provider = await activeEmbeddingProvider();
  if (!provider) return null;
  const vector = await requestEmbedding(provider, text);
  if (vector) embeddingCacheSet(key, vector);
  return vector;
}

/**
 * 搜索结果回哪些列。
 *
 * 之前关键词分支是 `select *`，posts 表每一列都跟着出去（实测单次 282,000 字节），
 * 其中 content 是整篇正文 —— 搜索结果没有任何一处读它，却把载荷撑爆。
 * 这里改成显式白名单：源站标识那一组内部同步来源列，连同 SEO、密码、
 * embedding 之类的内部列，一律不进结果。
 */
export const POST_SEARCH_COLUMNS = 'id, title, slug, excerpt, cover_url, published_at, created_at, updated_at';

/**
 * 正文片段长度。
 *
 * 搜索页只需要一段命中上下文，不需要整篇正文：片段单独命名成 content_snippet，
 * 前端能显示，但拿不到全篇。
 */
export const POST_SEARCH_SNIPPET_LENGTH = 300;

/**
 * 走全文索引的关键词匹配。
 *
 * 表达式必须与 ul_posts 的 idx_posts_search **逐字一致**（title || ' ' ||
 * coalesce(content,'')），否则 Postgres 认不出这是同一个表达式，索引就用不上。
 * 实测确认：该表达式命中时计划里会出现
 * `Bitmap Index Scan on idx_posts_search ... Index Cond: (to_tsvector(...) @@ ...)`。
 */
const KEYWORD_INDEXED_PREDICATE = `to_tsvector('simple', p.title || ' ' || coalesce(p.content, '')) @@ websearch_to_tsquery('simple', $1)`;

/**
 * 子串匹配（兜底）。
 *
 * 'simple' 分词把一整串汉字当成一个词元，搜「原」匹配不到「原来」。
 * 所以全文索引那一路查不到时，还要用子串匹配兜一次 —— 否则中文搜索直接
 * 变成「搜不到东西」。
 */
const KEYWORD_SUBSTRING_PREDICATE = `(p.title ilike $1 or coalesce(p.excerpt,'') ilike $1 or coalesce(p.content,'') ilike $1)`;

export async function searchPosts(rawQuery: string, rawLimit = 10) {
  const query = rawQuery.trim();
  const limit = Math.min(50, Math.max(1, Math.trunc(rawLimit) || 10));
  if (!query) return { results: [], total: 0, mode: 'keyword' };

  // 第一步：关键词。先走全文索引（老写法是 ilike 前导通配符 → 整表扫，
  // 库里 1.28MB 的 GIN 索引一次都没被用上）。
  const indexedRows = await many<Record<string, unknown>>(
    `select ${POST_SEARCH_COLUMNS},
            left(coalesce(content, ''), ${POST_SEARCH_SNIPPET_LENGTH}) as content_snippet
     from ${table('posts')} p
     where p.status = 'publish' and p.type = 'post' and ${KEYWORD_INDEXED_PREDICATE}
     order by p.published_at desc nulls last, p.id desc
     limit $2`,
    [query, limit],
  ).catch(() => [] as Record<string, unknown>[]);

  if (indexedRows.length > 0) {
    return { results: indexedRows, total: indexedRows.length, mode: 'keyword' };
  }

  // 第二步：关键词一个都没命中 —— 用子串匹配再找一遍（中文短词靠这条路）。
  const substringRows = await many<Record<string, unknown>>(
    `select ${POST_SEARCH_COLUMNS},
            left(coalesce(content, ''), ${POST_SEARCH_SNIPPET_LENGTH}) as content_snippet
     from ${table('posts')} p
     where p.status = 'publish' and p.type = 'post' and ${KEYWORD_SUBSTRING_PREDICATE}
     order by p.published_at desc nulls last, p.id desc
     limit $2`,
    [`%${query}%`, limit],
  ).catch(() => [] as Record<string, unknown>[]);
  if (substringRows.length > 0) {
    return { results: substringRows, total: substringRows.length, mode: 'keyword' };
  }

  // 第三步：关键词彻底没有 —— 这时才回退语义搜索。
  // 以前是无条件先调付费 embedding API（关键词有没有命中都调），而且
  // 没有缓存、没有出网校验 —— 一个免费搜索接口变成了按流量计费的服务。
  const vector = await searchEmbedding(query).catch(() => null);
  if (vector) {
    const semanticRows = await many<Record<string, unknown>>(
      `select ${POST_SEARCH_COLUMNS},
              left(coalesce(content, ''), ${POST_SEARCH_SNIPPET_LENGTH}) as content_snippet,
              1 - (embedding <=> $1::vector) as score
       from ${table('posts')}
       where status = 'publish' and type = 'post' and embedding is not null
       order by embedding <=> $1::vector
       limit $2`,
      [vector, limit],
    ).catch(() => []);
    if (semanticRows.length > 0) return { results: semanticRows, total: semanticRows.length, mode: 'semantic' };
  }

  return { results: [], total: 0, mode: 'keyword' };
}
