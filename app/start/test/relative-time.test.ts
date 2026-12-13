import { describe, expect, test } from 'bun:test';
import { formatAbsoluteDate, formatRelativeTime, toMillis } from '../src/web/lib/relative-time';

/**
 * 全站共用的相对时间实现。
 *
 * 这里钉住的是**行为**（每个时间桶渲染成什么文案），不是实现细节：
 * 之前这条逻辑散在十来个文件里各写一份，行为还不一致（有的把不足一分钟
 * 写成「刚刚」，有的写成「0 分钟前」；有的过了 30 天还显示「N 天前」，
 * 有的折算成「N 个月前」）。收敛之后各调用点只保留自己要的那一种。
 */

const NOW = Date.UTC(2026, 11, 13, 12, 0, 0); // 2026-12-13 12:00:00 UTC
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe('相对时间的单位阶梯', () => {
  test('不足一分钟显示「刚刚」', () => {
    expect(formatRelativeTime(NOW, NOW)).toBe('刚刚');
    expect(formatRelativeTime(NOW - 59_000, NOW)).toBe('刚刚');
  });

  test('分钟 / 小时 / 天各按整桶向下取整', () => {
    expect(formatRelativeTime(NOW - 1 * MIN, NOW)).toBe('1 分钟前');
    expect(formatRelativeTime(NOW - 59 * MIN, NOW)).toBe('59 分钟前');
    expect(formatRelativeTime(NOW - 60 * MIN, NOW)).toBe('1 小时前');
    expect(formatRelativeTime(NOW - 23 * HOUR, NOW)).toBe('23 小时前');
    expect(formatRelativeTime(NOW - 24 * HOUR, NOW)).toBe('1 天前');
    expect(formatRelativeTime(NOW - 29 * DAY, NOW)).toBe('29 天前');
  });

  test('过了 30 天折算成月 / 年', () => {
    expect(formatRelativeTime(NOW - 30 * DAY, NOW)).toBe('1 个月前');
    expect(formatRelativeTime(NOW - 330 * DAY, NOW)).toBe('11 个月前');
    expect(formatRelativeTime(NOW - 400 * DAY, NOW)).toBe('1 年前');
  });
});

describe('输入格式', () => {
  test('Unix 秒、Unix 毫秒与 Date 指向同一刻', () => {
    const target = NOW - 3 * HOUR;
    expect(formatRelativeTime(target, NOW)).toBe('3 小时前');
    expect(formatRelativeTime(target / 1000, NOW)).toBe('3 小时前');
    expect(formatRelativeTime(new Date(target), NOW)).toBe('3 小时前');
    expect(formatRelativeTime(new Date(target).toISOString(), NOW)).toBe('3 小时前');
  });

  test('解析不了的输入返回空串，不抛异常', () => {
    expect(formatRelativeTime(null, NOW)).toBe('');
    expect(formatRelativeTime(undefined, NOW)).toBe('');
    expect(formatRelativeTime('', NOW)).toBe('');
    expect(formatRelativeTime('不是时间', NOW)).toBe('');
    expect(formatRelativeTime(0, NOW)).toBe('');
    expect(toMillis('不是时间')).toBeNull();
  });
});

describe('未来时间', () => {
  test('差值为负时按「刚刚」处理，不会渲染出「-1 分钟前」', () => {
    expect(formatRelativeTime(NOW + 5 * MIN, NOW)).toBe('刚刚');
    expect(formatRelativeTime(NOW + 30 * DAY, NOW)).toBe('刚刚');
  });
});

describe('各调用点自己的差异', () => {
  test('不足一分钟可以显示「0 分钟前」', () => {
    expect(formatRelativeTime(NOW - 10_000, NOW, { underMinute: 'zero' })).toBe('0 分钟前');
    expect(formatRelativeTime(NOW - 10_000, NOW, { underMinute: 'empty' })).toBe('');
  });

  test('foldAfterDays=0 表示永远停在「N 天前」，不再折算月 / 年', () => {
    expect(formatRelativeTime(NOW - 400 * DAY, NOW, { foldAfterDays: 0 })).toBe('400 天前');
    expect(formatRelativeTime(NOW - 29 * DAY, NOW, { foldAfterDays: 0 })).toBe('29 天前');
  });
});

test('绝对日期固定成 年-月-日 两位补零', () => {
  expect(formatAbsoluteDate(2026, 5, 9)).toBe('2026-05-09');
  expect(formatAbsoluteDate(2026, 12, 31)).toBe('2026-12-31');
});
