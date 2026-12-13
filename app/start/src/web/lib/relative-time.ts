/**
 * 全站统一的「相对时间」实现。
 *
 * 以前这条逻辑在十来个文件里各写一份，行为并不一致：有的把「不足一分钟」
 * 写成「刚刚」，有的写成「0 分钟前」；有的超过 30 天还显示「N 天前」，
 * 有的折算成「N 个月前」。这里收敛成一份实现 + 少量开关，各调用点只保留
 * 自己真正需要的差异。
 *
 * 单位阶梯（默认）：
 *   刚刚 → N 分钟前 → N 小时前 → N 天前 → N 个月前 → N 年前
 */

/** 相对时间能接受的输入：Unix 秒 / Unix 毫秒 / 日期串 / Date。 */
export type RelativeTimeInput = string | number | Date | null | undefined;

export interface RelativeTimeOptions {
  /**
   * 不足一分钟时的文案：
   * - 'just-now'（默认）→「刚刚」
   * - 'zero'          → 「0 分钟前」
   * - 'empty'         → 空串（整块不显示）
   */
  underMinute?: 'just-now' | 'zero' | 'empty';
  /**
   * 超过多少天改用「N 个月前 / N 年前」。默认 30。
   * 传 0 表示永远停在「N 天前」。
   */
  foldAfterDays?: number;
}

/**
 * 把各种输入统一成毫秒时间戳；解析不了返回 null。
 *
 * 数字按量级区分秒 / 毫秒：小于 1e12 一律当 Unix 秒（1e12 毫秒是 2001 年，
 * 不可能是一条评论或一条动态的时间戳），再大的当毫秒。
 */
export function toMillis(value: RelativeTimeInput): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    return value < 1e12 ? value * 1000 : value;
  }
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  // 纯数字串按 Unix 秒 / 毫秒处理，其余当日期串交给 Date 解析。
  if (/^\d+$/.test(trimmed)) {
    const numeric = Number(trimmed);
    if (!Number.isFinite(numeric) || numeric <= 0) return null;
    return numeric < 1e12 ? numeric * 1000 : numeric;
  }
  const ms = new Date(trimmed).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * 相对时间。
 *
 * @param value 时间戳（秒 / 毫秒）或日期串
 * @param now   「现在」的时刻，默认取当前时间。测试里可以显式传。
 * @param options 各调用点自己的差异（见 RelativeTimeOptions）
 */
export function formatRelativeTime(
  value: RelativeTimeInput,
  now: number | Date = Date.now(),
  settings: RelativeTimeOptions = {},
): string {
  const ms = toMillis(value);
  if (ms === null) return '';
  const nowMs = now instanceof Date ? now.getTime() : now;
  // 未来时间按「刚刚」处理：差值为负会渲染出「-1 分钟前」这种文案。
  const diff = Math.max(0, Math.floor((nowMs - ms) / 1000));

  const underMinute = settings.underMinute ?? 'just-now';
  if (diff < 60) {
    if (underMinute === 'empty') return '';
    if (underMinute === 'zero') return '0 分钟前';
    return '刚刚';
  }

  const mins = Math.floor(diff / 60);
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);

  const foldAfterDays = settings.foldAfterDays ?? 30;
  if (!foldAfterDays || days < foldAfterDays) return `${days} 天前`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} 个月前`;
  return `${Math.floor(months / 12)} 年前`;
}

/**
 * 绝对日期：年-月-日。
 *
 * 相对时间用腻了（或者干脆不是「多久以前」而是「哪一天」）时用它。
 */
export function formatAbsoluteDate(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
