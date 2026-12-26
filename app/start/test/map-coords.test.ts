import { expect, test } from 'bun:test';
import { wgs84ToGcj02 } from '../src/web/lib/map-coords';

test('国内坐标做 WGS-84 → GCJ-02 偏移校正，幅度在数百米内', () => {
  // 日照岚山（站点足迹数据中的真实坐标）
  const [lng, lat] = wgs84ToGcj02(119.52719, 35.4164599);
  expect(lng - 119.52719).toBeGreaterThan(0.002);
  expect(lng - 119.52719).toBeLessThan(0.01);
  expect(Math.abs(lat - 35.4164599)).toBeLessThan(0.01);
});

test('北京天安门转换结果落在常见 GCJ-02 偏移区间', () => {
  const [lng, lat] = wgs84ToGcj02(116.397428, 39.90923);
  expect(lng).toBeCloseTo(116.403672, 5);
  expect(lat).toBeCloseTo(39.910634, 5);
});

test('境外坐标与非有限数原样返回', () => {
  expect(wgs84ToGcj02(139.6917, 35.6895)).toEqual([139.6917, 35.6895]);
  expect(wgs84ToGcj02(Number.NaN, 35.4164599)).toEqual([Number.NaN, 35.4164599]);
});
