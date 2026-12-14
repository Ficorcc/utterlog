import { describe, expect, test } from 'bun:test';
import { datePartsInTimeZone, formatMonthDayInTimeZone } from '../src/web/lib/timezone';

/**
 * 友链「最后更新时间」必须按站点时区算。
 *
 * 这个函数 SSR 和客户端各跑一次：服务器在 America/Los_Angeles（Bun 进程按 UTC），
 * 读者浏览器在本地时区。用 new Date().getFullYear()/getMonth()/getDate() 时，
 * 同一个时间戳两边算出的日期差一天 —— React 一比对就是 hydration 失败（#418），
 * 页面反复重渲染。线上 36 条友链里有 6 条日期对不上。
 *
 * 这个 bug 一度被误判成 View Transition 引起的：开了 view transition 只是把
 * 静默的 mismatch 放大成看得见的死循环，回滚它并没有修掉根因。
 *
 * 这里断言的是共享换算函数**算出来的日期**：给定时区，就算那个时区的日子。
 */

/** 2026-12-14 16:30 UTC —— 在上海已经是 15 号，在纽约还是 14 号。 */
const CROSS_DAY_UTC = Date.UTC(2026, 11, 14, 16, 30);

describe('按站点时区换算日期', () => {
  test('同一个时间戳在不同站点时区算出不同的日子', () => {
    expect(datePartsInTimeZone(CROSS_DAY_UTC, 'Asia/Shanghai')).toEqual({ year: 2026, month: 12, day: 15 });
    expect(datePartsInTimeZone(CROSS_DAY_UTC, 'America/New_York')).toEqual({ year: 2026, month: 12, day: 14 });
    expect(datePartsInTimeZone(CROSS_DAY_UTC, 'UTC')).toEqual({ year: 2026, month: 12, day: 14 });
  });

  test('不是取运行环境的本地时区', () => {
    // 服务器在 America/Los_Angeles、读者在 Asia/Shanghai，两边都得按站点时区算。
    const shanghai = datePartsInTimeZone(CROSS_DAY_UTC, 'Asia/Shanghai');
    const newYork = datePartsInTimeZone(CROSS_DAY_UTC, 'America/New_York');
    expect(shanghai.day).not.toBe(newYork.day);
  });

  test('月日格式跟着时区走', () => {
    expect(formatMonthDayInTimeZone(CROSS_DAY_UTC, 'Asia/Shanghai')).toBe('12/15');
    expect(formatMonthDayInTimeZone(CROSS_DAY_UTC, 'UTC')).toBe('12/14');
  });

  test('非法时区退回运行环境本地日期，不会崩', () => {
    const parts = datePartsInTimeZone(CROSS_DAY_UTC, 'Not/AZone');
    expect(parts.year).toBeGreaterThan(2000);
    expect(parts.month).toBeGreaterThanOrEqual(1);
    expect(parts.day).toBeGreaterThanOrEqual(1);
  });
});

describe('相对天数按日历天算', () => {
  /** 与页面里同一个算法：日历天序号相减，而不是按 86400 秒整除。 */
  function dayNumber(ms: number, timeZone: string) {
    const { year, month, day } = datePartsInTimeZone(ms, timeZone);
    return Math.floor(Date.UTC(year, month - 1, day) / 86400000);
  }

  test('昨天 23:50 与今天 00:10 相差一天，而不是零天', () => {
    const zone = 'Asia/Shanghai';
    const yesterdayNight = Date.UTC(2026, 11, 13, 15, 50); // 上海 23:50
    const todayMorning = Date.UTC(2026, 11, 13, 16, 10);    // 上海 00:10
    // 按 86400 秒整除：这两个时间戳只差 20 分钟，会被算成同一天
    expect(Math.floor(todayMorning / 1000) - Math.floor(yesterdayNight / 1000)).toBeLessThan(3600);
    // 按日历天算：跨了一天
    expect(dayNumber(todayMorning, zone) - dayNumber(yesterdayNight, zone)).toBe(1);
  });

  test('同一天内的两次访问算同一天', () => {
    const zone = 'Asia/Shanghai';
    expect(dayNumber(Date.UTC(2026, 11, 13, 2, 0), zone) - dayNumber(Date.UTC(2026, 11, 13, 10, 0), zone)).toBe(0);
  });
});
