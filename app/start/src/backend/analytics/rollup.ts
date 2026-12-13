import { table } from '../config';
import { exec, many, nowUnix, one } from '../db/helpers';
import { optionValue, saveOption } from '../db/options';
import { normalizeCountryPair } from '../services/tracking';

const retentionDays = 90;
/**
 * 跑批游标：上次跑批到的日期（YYYY-MM-DD，站点时区）。
 *
 * 没有它的话，每轮都要把所有历史日期重跑一遍：生产库 91 个不同日期 ×
 * 4 个维度 = 364 次全表聚合，而且日期比较是「列上套函数」，索引根本用不上。
 */
export const ROLLUP_CURSOR_OPTION = 'stats_rollup_last_date';

const dimensions: Record<string, string> = {
  browser: 'browser',
  os: 'os',
  device: 'device_type',
};

export function rowsChanged(result: unknown) {
  if (result && typeof result === 'object' && 'count' in result) {
    return Number((result as { count?: number }).count || 0);
  }
  return 0;
}

async function siteTimeZone() {
  return (await optionValue('site_timezone', 'Asia/Shanghai')).trim() || 'Asia/Shanghai';
}

function parseDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || '').trim());
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

function formatDate(year: number, month: number, day: number) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** 日期加减（纯日历运算，不涉及时区）。 */
export function addDays(date: string, days: number) {
  const parsed = parseDate(date);
  if (!parsed) return '';
  const stamp = Date.UTC(parsed.year, parsed.month - 1, parsed.day) + days * 86400_000;
  const moved = new Date(stamp);
  return formatDate(moved.getUTCFullYear(), moved.getUTCMonth() + 1, moved.getUTCDate());
}

/** 含首尾的天数。 */
export function daysBetween(from: string, to: string) {
  const start = parseDate(from);
  const end = parseDate(to);
  if (!start || !end) return 0;
  const fromStamp = Date.UTC(start.year, start.month - 1, start.day);
  const toStamp = Date.UTC(end.year, end.month - 1, end.day);
  return Math.round((toStamp - fromStamp) / 86400_000) + 1;
}

/**
 * 这一轮要跑哪几天。
 *
 * - 有游标：从游标那天开始重跑（含游标当天，补上迟到的日志），跑到昨天。
 * - 没游标（第一次跑）：从日志里最早的一天开始。
 * - 今天的日志不跑 —— 这一天还没结束，跑出来的数一定是残的。
 */
export function rollupWindow(input: { cursor?: string; earliest?: string; today: string }) {
  const lastDay = addDays(input.today, -1);
  if (!lastDay) return null;
  const cursor = String(input.cursor || '').trim();
  const start = parseDate(cursor) ? cursor : String(input.earliest || '').trim();
  if (!parseDate(start)) return null;
  if (start > lastDay) return null;
  return { start, end: lastDay, days: daysBetween(start, lastDay) };
}

async function rollupWindowFromDb(timeZone: string) {
  const todayRow = await one<{ date: string }>(
    `select (now() at time zone $1)::date::text as date`, [timeZone],
  ).catch(() => null);
  const today = String(todayRow?.date || '');
  if (!parseDate(today)) return null;
  const cursor = String(await optionValue(ROLLUP_CURSOR_OPTION, '')).trim();
  let earliest = '';
  if (!parseDate(cursor)) {
    const earliestRow = await one<{ date: string }>(
      `select (to_timestamp(min(created_at)) at time zone $1)::date::text as date
       from ${table('access_logs')} where created_at > 0`, [timeZone],
    ).catch(() => null);
    earliest = String(earliestRow?.date || '');
  }
  return rollupWindow({ cursor, earliest, today });
}

/**
 * 一天一个维度一次聚合 —— 但**过滤用区间比较**，不用「列上套函数」。
 *
 * `created_at` 是 integer（Unix 秒），所以边界直接算成两个 epoch：
 * 起点是起始那天的站点时区零点，终点是最后一天的次日零点（不含）。
 * 这样 created_at 上的索引能直接用上。
 */
function rangeAggregateSql(column: string) {
  return `
    with bounds as (
      select extract(epoch from (($1::date)::timestamp at time zone $3))::bigint as start_ts,
             extract(epoch from (($2::date + 1)::timestamp at time zone $3))::bigint as end_ts
    )
    insert into ${table('stats_daily')} (date, dimension, dim_value, dim_extra, visits, unique_visitors)
    select ((to_timestamp(created_at) at time zone $3))::date, $4, coalesce(${column}, ''), '',
           count(*)::int,
           count(distinct coalesce(nullif(visitor_id,''), ip))::int
    from ${table('access_logs')}, bounds
    where created_at >= bounds.start_ts and created_at < bounds.end_ts
    group by 1, 3
    on conflict (date, dimension, dim_value, dim_extra) do update set
      visits = excluded.visits,
      unique_visitors = excluded.unique_visitors`;
}

/**
 * 国家维度：按「日期 + 代码」聚合，名称统一在应用侧归一。
 *
 * 按代码分组而不是按名称分组：同一个国家在日志里可能有「中国」「CN」两种写法，
 * 按名称分组会把它算成两行。名称用 mode() 取当天最常见的那一个，再交给
 * normalizeCountryPair 归一成「固定名称 + 两位大写代码」。
 */
function countryAggregateSql() {
  return `
    with bounds as (
      select extract(epoch from (($1::date)::timestamp at time zone $3))::bigint as start_ts,
             extract(epoch from (($2::date + 1)::timestamp at time zone $3))::bigint as end_ts
    )
    select ((to_timestamp(created_at) at time zone $3))::date as date,
           upper(coalesce(country,'')) as code,
           mode() within group (order by coalesce(country_name,'')) as name,
           count(*)::int as visits,
           count(distinct coalesce(nullif(visitor_id,''), ip))::int as unique_visitors
    from ${table('access_logs')}, bounds
    where created_at >= bounds.start_ts and created_at < bounds.end_ts
    group by 1, 2`;
}

async function rollupRange(start: string, end: string, timeZone: string) {
  for (const [dimension, column] of Object.entries(dimensions)) {
    await exec(rangeAggregateSql(column), [start, end, timeZone, dimension]);
  }
  const countries = await many<{ date: string; code: string; name: string; visits: number; unique_visitors: number }>(
    countryAggregateSql(), [start, end, timeZone],
  ).catch(() => []);
  for (const row of countries) {
    const code = String(row.code || '').trim();
    if (!code) continue;
    const { name } = normalizeCountryPair(code, row.name);
    await exec(
      `insert into ${table('stats_daily')} (date, dimension, dim_value, dim_extra, visits, unique_visitors)
       values ($1::date, 'country', $2, $3, $4::int, $5::int)
       on conflict (date, dimension, dim_value, dim_extra) do update set
         visits = excluded.visits,
         unique_visitors = excluded.unique_visitors`,
      [String(row.date || ''), name, code, Number(row.visits || 0), Number(row.unique_visitors || 0)],
    );
  }
}

export async function rollupAccessLogs() {
  const timeZone = await siteTimeZone();
  const window = await rollupWindowFromDb(timeZone);
  let rolledDays = 0;
  if (window) {
    await rollupRange(window.start, window.end, timeZone);
    rolledDays = window.days;
    // 游标只在这一轮全部跑完之后才写：中途失败就还是从上次的地方重来，
    // 不会把没跑过的日期当成跑过了。
    await saveOption(ROLLUP_CURSOR_OPTION, window.end).catch(() => {});
  }
  const cutoff = nowUnix() - retentionDays * 86400;
  const result = await exec(`delete from ${table('access_logs')} where created_at < $1`, [cutoff]).catch(() => null);
  const prunedRaw = rowsChanged(result);
  return { rolled_days: rolledDays, pruned_raw: prunedRaw };
}

export function startAnalyticsRollup() {
  const run = () => rollupAccessLogs()
    .then((result) => console.log(`[analytics-rollup] rolled_days=${result.rolled_days} pruned_raw=${result.pruned_raw}`))
    .catch((err) => console.error('[analytics-rollup] error', err));
  setTimeout(run, 5 * 60_000).unref();
  setInterval(run, 24 * 60 * 60_000).unref();
}
