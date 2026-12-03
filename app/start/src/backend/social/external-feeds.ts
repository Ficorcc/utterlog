import { exec, many, nowUnix, one } from '../db/helpers';
import { table } from '../config';

/**
 * exec 返回 postgres 的 RowList，直接当 { count } 断言会被 TS 判成
 * 「类型重叠不足」（TS2352）。仓库里其它地方（routes/compat.ts、routes/ai.ts、
 * analytics/rollup.ts）都用同一个 rowsChanged 读受影响行数，这里保持一致。
 */
function rowsChanged(result: unknown): number {
  if (result && typeof result === 'object' && 'count' in result) {
    return Number((result as { count?: number }).count || 0);
  }
  return 0;
}

/**
 * 外部 JSON 聚合源抓取器（lilog / 允赫聚合）。
 *
 * 两站响应字段不同，这里做自适应映射：
 *  - 允赫聚合 jh.3v.hk: { success, data: [{ id, title, link, description,
 *      pub_date: "YYYY-MM-DD HH:mm:ss", feed_title, feed_id }] }
 *  - lilog: { status: "success", data: [{ ...字段以实际为准，title/link/pub_date
 *      多种命名都尝试 }] }
 * guid 取站内 id（最稳）；无 id 时回退 link。pub_date 解析失败落 0（展示层
 * 按 pub_date desc nulls last 兜底）。
 */

type ExternalItem = {
  title: string;
  link: string;
  description: string;
  pub_date: number;
  guid: string;
  site_name: string;
};

function pickField(obj: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

function parsePubDate(value: string): number {
  if (!value) return 0;
  const normalized = value.trim().replace(' ', 'T');
  const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized) ? normalized : `${normalized}+08:00`;
  const ms = Date.parse(withZone);
  if (!Number.isNaN(ms)) return Math.floor(ms / 1000);
  const fallback = Date.parse(value);
  return Number.isNaN(fallback) ? 0 : Math.floor(fallback / 1000);
}

function mapItem(raw: Record<string, unknown>): ExternalItem | null {
  const title = pickField(raw, ['title', 'post_title', 'name']);
  const link = pickField(raw, ['link', 'url', 'guid', 'permalink']);
  if (!title && !link) return null;
  const id = pickField(raw, ['id', 'item_id', 'post_id']);
  const description = pickField(raw, ['description', 'summary', 'content', 'excerpt']);
  const pubDateRaw = pickField(raw, ['pub_date', 'published', 'pubDate', 'date', 'created_at', 'time']);
  return {
    title,
    link,
    description: description.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500),
    pub_date: parsePubDate(pubDateRaw),
    guid: id || link,
    site_name: pickField(raw, ['feed_title', 'source_title', 'site_name', 'blog_name', 'author']),
  };
}

async function fetchJsonItems(apiUrl: string): Promise<ExternalItem[]> {
  const response = await fetch(apiUrl, {
    signal: AbortSignal.timeout(20_000),
    headers: { 'user-agent': 'UtterlogFeedFetcher/1.0 (+https://ficor.net)' },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const payload = (await response.json()) as Record<string, unknown>;
  const rawItems = Array.isArray(payload.data)
    ? payload.data
    : Array.isArray((payload as { items?: unknown[] }).items)
      ? (payload as { items: unknown[] }).items
      : [];
  const mapped: ExternalItem[] = [];
  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') continue;
    const item = mapItem(entry as Record<string, unknown>);
    if (item) mapped.push(item);
  }
  return mapped;
}

export async function runExternalFeedFetch() {
  const sources = await many<{ id: number; api_url: string }>(
    `select id, api_url from ${table('feed_external_sources')} where enabled = true order by id asc`,
  ).catch(() => [] as { id: number; api_url: string }[]);
  const result = { sources: sources.length, fetched: 0, new_items: 0, failed: 0, errors: [] as string[] };
  for (const source of sources) {
    try {
      const items = await fetchJsonItems(source.api_url);
      result.fetched++;
      const now = nowUnix();
      for (const item of items) {
        const changed = await exec(
          `insert into ${table('feed_external_items')} (source_id, title, link, description, pub_date, guid, site_name, created_at)
           values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (source_id, guid) do nothing`,
          [source.id, item.title, item.link, item.description, item.pub_date, item.guid, item.site_name, now],
        ).catch(() => null);
        if (rowsChanged(changed) > 0) result.new_items++;
      }
      await exec(`update ${table('feed_external_sources')} set last_fetched_at = $1 where id = $2`, [now, source.id]).catch(() => {});
    } catch (err) {
      result.failed++;
      result.errors.push(`${source.api_url.slice(0, 80)}: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }
  // 与 RSS 条目同一保留窗口，按 created_at 清理过期
  await exec(`delete from ${table('feed_external_items')} where created_at < $1`, [nowUnix() - 7 * 24 * 3600]).catch(() => {});
  return result;
}

export async function externalFeedStats() {
  const count = await one<{ count: string }>(
    `select count(*)::text as count from ${table('feed_external_sources')} where enabled = true`,
  ).catch(() => null);
  return { sources: Number(count?.count || 0) };
}
