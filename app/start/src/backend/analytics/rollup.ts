import { table } from '../config';
import { exec, many, nowUnix, one } from '../db/helpers';
import { optionValue, saveOption } from '../db/options';
import { siteTimeZone } from '../services/options';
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

function parseDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || '').trim());
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

function formatDate(year: number, month: number, day: number) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * 聚合结果的日期统一成 YYYY-MM-DD 字符串。
 *
 * postgres.js 会把 PG 的 `date` 列解析成 JS `Date`。以前这里直接
 * `String(row.date)` 就往 `unnest($1::text[])` 里塞，得到的是
 * "Sun Dec 13 2026 00:00:00 GMT+0000 (Coordinated Universal Time)" ——
 * PG 要么报 invalid input syntax for type date (22007)，要么把
 * "GMT+0800" 当时区名解析报 time zone not recognized (22023)，
 * 整轮跑批失败、游标不推进，后台统计就一直停在旧数据上。
 */
export function normalizeRollupDate(value: unknown) {
  if (value instanceof Date) {
    // PG 的 date 没有时区，驱动给的是 UTC 午夜；取 UTC 日历日才不会偏一天。
    if (Number.isNaN(value.getTime())) return '';
    return value.toISOString().slice(0, 10);
  }
  const text = String(value ?? '').trim();
  return parseDate(text) ? text : '';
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
    -- 必须用 to_char 输出文本：postgres.js 会把 PG 的 date 列解析成 JS Date，
    -- 直接 String(Date) 得到 "Sun Dec 13 2026 00:00:00 GMT+0000 ..."，
    -- 再塞回 SQL 的 ::date / ::text[] 就是 22007 / 22023，整轮跑批失败。
    select to_char((to_timestamp(created_at) at time zone $3), 'YYYY-MM-DD') as date,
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
  // 名称统一在应用侧归一（normalizeCountryPair 的口径：两位大写代码 + 固定名称）。
  const normalized = countries
    .map((row) => {
      const code = String(row.code || '').trim();
      if (!code) return null;
      const { name } = normalizeCountryPair(code, row.name);
      return { date: normalizeRollupDate(row.date), code, name, visits: Number(row.visits || 0), uniques: Number(row.unique_visitors || 0) };
    })
    .filter((row): row is { date: string; code: string; name: string; visits: number; uniques: number } => row !== null && row.date !== '');
  if (!normalized.length) return;

  // 先删掉「同一天、同一个代码、但名称不同」的旧行，再写新的。
  //
  // stats_daily 的主键是 (date, dimension, dim_value, dim_extra)，而 country
  // 维度的 dim_value 存的是**名称**、dim_extra 存的是代码。于是名称口径一改
  // （比如 ID 从「印度」纠正成「印度尼西亚」），主键就变了，upsert 认不出来
  // —— 它会插一条新行，旧名那行永远留着，同一个国家在统计里裂成两行。
  // 这里按「日期 + 代码」把旧行清掉，名称就能跟着代码走。
  //
  // 以前是每行一条 DELETE + 一条 INSERT（N 行 = 2N 次串行往返），现在两条
  // SQL 走完全部国家。
  await exec(
    `delete from ${table('stats_daily')} d
     where d.dimension = 'country'
       and exists (
         select 1 from unnest($1::text[], $2::text[], $3::text[]) as f(date, code, name)
         where f.date::date = d.date and f.code = d.dim_extra and d.dim_value <> f.name
       )`,
    [normalized.map((row) => row.date), normalized.map((row) => row.code), normalized.map((row) => row.name)],
  );
  await exec(
    `insert into ${table('stats_daily')} (date, dimension, dim_value, dim_extra, visits, unique_visitors)
     select f.date::date, 'country', f.name, f.code, f.visits::int, f.uniques::int
     from unnest($1::text[], $2::text[], $3::text[], $4::int[], $5::int[]) as f(date, code, name, visits, uniques)
     on conflict (date, dimension, dim_value, dim_extra) do update set
       visits = excluded.visits,
       unique_visitors = excluded.unique_visitors`,
    [
      normalized.map((row) => row.date),
      normalized.map((row) => row.code),
      normalized.map((row) => row.name),
      normalized.map((row) => row.visits),
      normalized.map((row) => row.uniques),
    ],
  );
}

/**
 * 清理 country 维度里的空行。
 *
 * 「空行」= dim_value 为空：那是访问日志里国家字段为空、或者历史遗留的写法。
 * 主键里有 dim_value，空行就是一条独立的记录，跑批的 upsert 永远碰不到它 ——
 * 于是它就一直躺在统计表里（生产库曾有 76 行）。
 *
 * 处理方式不是直接删：这些行里有真实访问量（生产库 76 行合计 817 次访问）。
 * 直接删等于丢掉一段历史。合并到「未知」这个有意义的维度值上，既清掉了空行
 * 又不丢数据。合并按日期聚合，同一天的多次空行也合成一行。
 */
export async function cleanupEmptyCountryRows() {
  const moved = await exec(
    `with merged as (
       select date, sum(visits)::int as visits, sum(unique_visitors)::int as unique_visitors
       from ${table('stats_daily')}
       where dimension = 'country' and coalesce(dim_value, '') = ''
       group by date
     )
     insert into ${table('stats_daily')} (date, dimension, dim_value, dim_extra, visits, unique_visitors)
     select date, 'country', '未知', '', visits, unique_visitors from merged
     on conflict (date, dimension, dim_value, dim_extra) do update set
       visits = excluded.visits + ${table('stats_daily')}.visits,
       unique_visitors = excluded.unique_visitors + ${table('stats_daily')}.unique_visitors`,
  ).catch(() => null);
  const deleted = await exec(
    `delete from ${table('stats_daily')} where dimension = 'country' and coalesce(dim_value, '') = ''`,
  ).catch(() => null);
  return { moved: rowsChanged(moved), deleted: rowsChanged(deleted) };
}

/**
 * 统计表的保留期清理。
 *
 * stats_daily 与 stats_visitor_dates 都是只增不减的：跑批一天写几行，
 * 一年下来几万行；访客维度更是「一个访客一天一行」。而原始日志
 * （access_logs）有 90 天保留期 —— 日志删了，跑批出来的统计却留着，
 * 两边对不上，而且表还在一直长。
 *
 * 统计数据的可用期比原始日志长（一年足够看同比），但也不能无限留。
 */
const statsRetentionDays = 400;

export async function pruneStatsTables() {
  const cutoff = nowUnix() - statsRetentionDays * 86400;
  const cutoffDate = new Date(cutoff * 1000).toISOString().slice(0, 10);
  const daily = await exec(
    `delete from ${table('stats_daily')} where date < $1::date`, [cutoffDate],
  ).catch(() => null);
  const visitors = await exec(
    `delete from ${table('stats_visitor_dates')} where date < $1::date`, [cutoffDate],
  ).catch(() => null);
  return { daily: rowsChanged(daily), visitors: rowsChanged(visitors) };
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
  // 空行清理放在跑批之后：跑批这一轮可能又写进新的空行
  // （日志里国家字段为空的那批访问），清完这轮才是干净的。
  const cleaned = await cleanupEmptyCountryRows();
  const cutoff = nowUnix() - retentionDays * 86400;
  const result = await exec(`delete from ${table('access_logs')} where created_at < $1`, [cutoff]).catch(() => null);
  const prunedRaw = rowsChanged(result);
  const prunedStats = await pruneStatsTables();
  return {
    rolled_days: rolledDays,
    pruned_raw: prunedRaw,
    cleaned_empty_rows: cleaned.deleted,
    pruned_stats_daily: prunedStats.daily,
    pruned_stats_visitors: prunedStats.visitors,
  };
}

export function startAnalyticsRollup() {
  const run = () => rollupAccessLogs()
    .then((result) => console.log(
      `[analytics-rollup] rolled_days=${result.rolled_days} pruned_raw=${result.pruned_raw} `
      + `cleaned_empty_rows=${result.cleaned_empty_rows} pruned_stats_daily=${result.pruned_stats_daily} `
      + `pruned_stats_visitors=${result.pruned_stats_visitors}`,
    ))
    .catch((err) => console.error('[analytics-rollup] error', err));
  setTimeout(run, 5 * 60_000).unref();
  setInterval(run, 24 * 60 * 60_000).unref();
}
