import { optionValue } from '../db/options';
import { siteTimeZone } from './options';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** 按指定时区取 YYYY-MM-DD 日历日；时区非法时退回 UTC。 */
export function siteDateString(value = new Date(), timeZone = 'UTC'): string {
  try {
    const parts = new Intl.DateTimeFormat('en', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(value);
    const get = (type: string) => parts.find((part) => part.type === type)?.value || '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    return value.toISOString().slice(0, 10);
  }
}

/** 两个 YYYY-MM-DD 之间的日历日差（按 UTC 午夜算，不受夏令时影响）。 */
export function calendarDaysBetween(startDate: string, endDate: string): number {
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  return Math.round((end - start) / DAY_MS);
}

/**
 * 建站天数：按站点时区的自然日计算，含首尾（建站当天 = 1 天）。
 *
 * 起点优先级：
 *   1. 后台「设置 → 常规 → 建站时间」site_since（合法 YYYY-MM-DD）；
 *   2. 留空或非法时，退回最早已发布文章所在的自然日；
 *   3. 都没有则返回 0；起点晚于今天（未来日期）同样返回 0。
 *
 * 不用 Unix 秒直接相减再 ceil：那样既混用了 UTC 瞬时和站点自然日，
 * 又会在首篇文章发布的同一天内从 1 跳到 2。
 */
export function siteAgeDays(input: {
  since?: string | null;
  firstPostAt?: number;
  today?: string;
  timeZone?: string;
}): number {
  const timeZone = input.timeZone || 'Asia/Shanghai';
  const today = input.today || siteDateString(new Date(), timeZone);
  const since = String(input.since || '').trim();
  let start = '';
  if (DATE_RE.test(since)) {
    const parsed = Date.parse(`${since}T00:00:00Z`);
    // 排除 2026-02-30 这类日历上不存在的日期
    if (Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === since) {
      start = since;
    }
  }
  if (!start && Number(input.firstPostAt) > 0) {
    start = siteDateString(new Date(Number(input.firstPostAt) * 1000), timeZone);
  }
  if (!start || !DATE_RE.test(today)) return 0;
  const diff = calendarDaysBetween(start, today);
  return diff >= 0 ? diff + 1 : 0;
}

/** 读取站点设置后计算建站天数，供后台与公开统计共用。 */
export async function siteAgeDaysFromOptions(input: {
  firstPostAt?: number;
  now?: Date;
} = {}): Promise<number> {
  const [timeZone, since] = await Promise.all([
    siteTimeZone(),
    optionValue('site_since', ''),
  ]);
  return siteAgeDays({
    since,
    firstPostAt: input.firstPostAt,
    today: siteDateString(input.now || new Date(), timeZone),
    timeZone,
  });
}
