import { sql } from './client';

/**
 * 三个查询封装都接受一个可选的 AbortSignal。
 *
 * 为什么需要：公开页面的取数有 1.5 秒超时（见 server/public-pages.ts 的
 * safe()）。只靠 Promise.race 超时的话，**底层 SQL 不会被取消** —— 它会
 * 继续在连接池里跑完。匿名刷页面就能把池子占满，后台查询越堆越多。
 *
 * postgres.js 的 Query.signal() 会把取消请求发给服务端（不是本地丢弃
 * 结果），所以超时之后数据库那边是真的停下来了。
 */
export async function one<T extends Record<string, unknown>>(query: string, params: unknown[] = [], signal?: AbortSignal) {
  const rows = await sql.unsafe<T[]>(query, params as any[]).signal(signal ?? null);
  return rows[0] || null;
}

export async function many<T extends Record<string, unknown>>(query: string, params: unknown[] = [], signal?: AbortSignal) {
  return sql.unsafe<T[]>(query, params as any[]).signal(signal ?? null);
}

export async function exec(query: string, params: unknown[] = [], signal?: AbortSignal) {
  return sql.unsafe(query, params as any[]).signal(signal ?? null);
}

export function intParam(value: string | undefined, fallback = 0) {
  const parsed = Number.parseInt(value || '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function pageParams(search: URLSearchParams) {
  const page = Math.max(1, intParam(search.get('page') || undefined, 1));
  const perPageRaw = intParam(search.get('per_page') || search.get('limit') || undefined, 20);
  const perPage = Math.min(500, Math.max(1, perPageRaw));
  return { page, perPage, offset: (page - 1) * perPage };
}

export function nowUnix() {
  return Math.floor(Date.now() / 1000);
}
