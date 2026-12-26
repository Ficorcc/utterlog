import { expect, test } from 'bun:test';
import { normalizeRollupDate, rowsChanged } from '../src/backend/analytics/rollup';

test('rollup row counter reads postgres.js Result count from array-like results', () => {
  const result = [] as unknown[] & { count?: number };
  result.count = 7;

  expect(rowsChanged(result)).toBe(7);
  expect(rowsChanged({ count: 3 })).toBe(3);
  expect(rowsChanged([])).toBe(0);
  expect(rowsChanged(null)).toBe(0);
});

test('normalizeRollupDate 把 PG date 列解析出的 JS Date 转成 YYYY-MM-DD', () => {
  expect(normalizeRollupDate(new Date(Date.UTC(2026, 11, 13)))).toBe('2026-12-13');
  expect(normalizeRollupDate(new Date('2026-09-15T00:00:00.000Z'))).toBe('2026-09-15');
});

test('normalizeRollupDate 保留合法字符串、拒绝会打挂跑批的脏值', () => {
  expect(normalizeRollupDate('2026-12-25')).toBe('2026-12-25');
  expect(normalizeRollupDate(' 2026-12-25 ')).toBe('2026-12-25');
  expect(normalizeRollupDate('Sun Dec 13 2026 00:00:00 GMT+0800 (China Standard Time)')).toBe('');
  expect(normalizeRollupDate('gmt+0800')).toBe('');
  expect(normalizeRollupDate(new Date('invalid'))).toBe('');
  expect(normalizeRollupDate(null)).toBe('');
  expect(normalizeRollupDate(undefined)).toBe('');
});
