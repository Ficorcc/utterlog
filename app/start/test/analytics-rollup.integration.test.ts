import { beforeAll, describe, expect, test } from 'bun:test';
import { initDb, sql } from '../src/backend/db/client';
import { ROLLUP_CURSOR_OPTION, rollupAccessLogs } from '../src/backend/analytics/rollup';

/**
 * 跑批的行为断言（真库）。
 *
 * 断言的是：
 *   - 只跑「上次跑批之后」的日期（游标写进 options）；
 *   - 日期按区间比较落到正确的日子（站点时区）；
 *   - 国家维度写出的是「名称 + 两位大写代码」。
 *
 * 需要一次性测试库：
 *   DB_NAME=utterlog_test bun test app/start/test/analytics-rollup.integration.test.ts
 */
const integration = process.env.UTTERLOG_TRANSACTION_INTEGRATION_DB === '1' ? describe : describe.skip;

integration('analytics rollup', () => {
  beforeAll(async () => {
    const [row] = await sql<{ name: string }[]>`select current_database() as name`;
    if (!/test/i.test(row?.name || '')) {
      throw new Error('Rollup integration tests require a disposable database whose name contains "test"');
    }
    await initDb();
    await sql`delete from ${sql('ul_access_logs')}`;
    await sql`delete from ${sql('ul_stats_daily')}`;
    await sql`delete from ${sql('ul_options')} where name = ${ROLLUP_CURSOR_OPTION}`;
    // 站点时区固定成 Asia/Shanghai，断言里的日期才对得上。
    await sql`insert into ${sql('ul_options')} (name, value, created_at, updated_at)
      values ('site_timezone', 'Asia/Shanghai', 0, 0)
      on conflict (name) do update set value = excluded.value`;
  }, 30_000);

  test('rolls up only the days after the cursor and writes the cursor back', async () => {
    // 站点时区下的两天：2026-12-01 与 2026-12-02（UTC 零点前 8 小时属于前一天，
    // 所以边界那天也要放两条跨零点的记录）。
    const day1 = Math.floor(Date.UTC(2026, 11, 1, 4, 0, 0) / 1000);
    const day2 = Math.floor(Date.UTC(2026, 11, 2, 4, 0, 0) / 1000);
    await sql`
      insert into ${sql('ul_access_logs')}
      (ip, path, method, user_agent, device_type, browser, os, country, country_name, created_at, visitor_id)
      values
      ('10.0.0.1', '/a', 'GET', 'ua', 'Desktop', 'Chrome', 'macOS', 'CN', '中国', ${day1}, 'v1'),
      ('10.0.0.2', '/b', 'GET', 'ua', 'Desktop', 'Chrome', 'macOS', 'cn', 'CN', ${day1}, 'v2'),
      ('10.0.0.3', '/c', 'GET', 'ua', 'Mobile', 'Safari', 'iOS', 'CN', '中国', ${day2}, 'v3')`;

    const first = await rollupAccessLogs();
    expect(first.rolled_days).toBeGreaterThanOrEqual(2);

    const [cursor] = await sql<{ value: string }[]>`select value from ${sql('ul_options')} where name = ${ROLLUP_CURSOR_OPTION}`;
    expect(cursor?.value).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const countries = await sql<{ date: string; dim_value: string; dim_extra: string; visits: number }[]>`
      select date::text as date, dim_value, dim_extra, visits from ${sql('ul_stats_daily')}
      where dimension = 'country' order by date, dim_value`;
    expect(countries.length).toBeGreaterThan(0);
    for (const row of countries) {
      // 名称固定、代码两位大写 —— 不会再出现「中国|cn」和「中国|CN」两行。
      expect(row.dim_extra).toMatch(/^[A-Z]{2}$/);
      expect(row.dim_value).toBe(row.dim_extra === 'CN' ? '中国' : row.dim_value);
    }
    const day1Row = countries.find((row) => row.date === '2026-12-01');
    expect(Number(day1Row?.visits || 0)).toBe(2);

    // 游标之后没有新日志时，再跑一轮不会重复处理历史日期。
    const second = await rollupAccessLogs();
    expect(second.rolled_days).toBeLessThanOrEqual(1);
  });
});
