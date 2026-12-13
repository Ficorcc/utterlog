import { describe, expect, test } from 'bun:test';
import { addDays, daysBetween, rollupWindow } from '../src/backend/analytics/rollup';

/**
 * 跑批窗口的行为断言。
 *
 * 以前每轮都把所有历史日期重跑一遍（91 天 × 4 个维度 = 364 次全表聚合），
 * 现在只跑「上次跑批之后」的日期。
 */
describe('analytics rollup window', () => {
  test('adds days across month and year boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2024-03-01', -1)).toBe('2024-02-29');
    expect(addDays('not-a-date', 1)).toBe('');
  });

  test('counts days inclusively', () => {
    expect(daysBetween('2026-12-01', '2026-12-01')).toBe(1);
    expect(daysBetween('2026-12-01', '2026-12-03')).toBe(3);
    expect(daysBetween('2026-12-03', '2026-12-01')).toBe(-1);
  });

  test('first run starts at the earliest logged day and stops before today', () => {
    const window = rollupWindow({ cursor: '', earliest: '2026-12-01', today: '2026-12-10' });
    expect(window).toEqual({ start: '2026-12-01', end: '2026-12-09', days: 9 });
  });

  test('a later cursor only re-runs the days since the last rollup', () => {
    const window = rollupWindow({ cursor: '2026-12-08', earliest: '2026-12-01', today: '2026-12-10' });
    expect(window).toEqual({ start: '2026-12-08', end: '2026-12-09', days: 2 });
  });

  test('nothing to do when the cursor already reached yesterday', () => {
    const window = rollupWindow({ cursor: '2026-12-09', earliest: '2026-12-01', today: '2026-12-10' });
    expect(window).toEqual({ start: '2026-12-09', end: '2026-12-09', days: 1 });
  });

  test('a cursor in the future produces no window', () => {
    expect(rollupWindow({ cursor: '2026-12-20', earliest: '2026-12-01', today: '2026-12-10' })).toBeNull();
  });

  test('no cursor and no logs produces no window', () => {
    expect(rollupWindow({ cursor: '', earliest: '', today: '2026-12-10' })).toBeNull();
  });
});
