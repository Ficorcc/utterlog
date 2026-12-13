import { describe, expect, test } from 'bun:test';
import { renderToString } from 'react-dom/server';
import { datePartsInTimeZone } from '../src/web/lib/timezone';

/**
 * Intl.DateTimeFormat 实例必须是复用的。
 *
 * new Intl.DateTimeFormat() 是一次性对象，构造代价远高于 format() 本身。
 * 热力图一屏要按天换算 371 次日期，之前每次都 new 一个实例 —— 光这一项
 * 就能吃掉一帧的预算。这里断言的是行为：同样的时区换算第二次不该再
 * 造实例，整张热力图也不该造出成百上千个。
 */

/** 在 fn 执行期间统计 Intl.DateTimeFormat 的构造次数。 */
function withIntlCount<T>(fn: () => T): { result: T; count: number } {
  const original = Intl.DateTimeFormat;
  let count = 0;
  (Intl as any).DateTimeFormat = function (...args: any[]) {
    count += 1;
    return new (original as any)(...args);
  };
  try {
    const result = fn();
    return { result, count };
  } finally {
    (Intl as any).DateTimeFormat = original;
  }
}

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);

describe('时区换算的 Intl 实例复用', () => {
  test('同一个时区连续换算，第二次不再构造 Intl 实例', () => {
    const first = withIntlCount(() => datePartsInTimeZone(NOW, 'Asia/Shanghai'));
    const second = withIntlCount(() => datePartsInTimeZone(NOW + DAY, 'Asia/Shanghai'));
    expect(second.count).toBe(0);
    // 第一次至少要造出实例，否则第二次不可能是 0
    expect(first.count).toBeGreaterThan(0);
  });

  test('换算结果本身不受影响', () => {
    expect(datePartsInTimeZone(NOW, 'Asia/Shanghai')).toEqual({ year: 2026, month: 12, day: 13 });
    expect(datePartsInTimeZone(NOW, 'UTC')).toEqual({ year: 2026, month: 12, day: 13 });
  });

  test('渲染一整年热力图不会造出成百上千个 Intl 实例', async () => {
    const Heatmap = (await import('../src/web/components/blog/Heatmap')).default;
    const { result, count } = withIntlCount(() =>
      renderToString(<Heatmap data={[{ date: '2026-12-13', count: 3 }]} timeZone="Asia/Shanghai" />),
    );
    // 网格本身要渲染出来（53 周）
    expect(result).toContain('aspect-ratio:1');
    // 371 次日期换算最多只该造出「按选项分组」的那几个实例
    expect(count).toBeLessThanOrEqual(4);
  });
});
