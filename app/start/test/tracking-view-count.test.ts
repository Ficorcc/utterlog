import { beforeAll, describe, expect, mock, test } from 'bun:test';

/**
 * 浏览量计数。
 *
 * 读页面（SSR）不写计数，只有 /track 上报才写 —— 所以这里断言的是
 * **上报时真正发出去的那些 SQL**：站点总浏览量、文章浏览量、每日统计。
 */

const chromeUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** 事务里真正执行的 SQL。 */
const txStatements: { sql: string; params: unknown[] }[] = [];

/** 事务外执行的 SQL。 */
const statements: { sql: string; params: unknown[] }[] = [];

const tx = {
  unsafe: async (sql: string, params: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    txStatements.push({ sql: normalized, params });
    if (normalized.includes('select exists(')) return [{ exists: false }];
    if (normalized.includes('insert into ul_stats_visitor_dates')) return [{ inserted: true }];
    if (normalized.includes('insert into ul_access_logs')) return [{ id: 77 }];
    if (normalized.includes('update ul_posts set view_count')) return [{ id: 42 }];
    return [];
  },
};

mock.module('../src/backend/db/client', () => ({
  sql: {
    begin: async (fn: (tx: typeof tx) => Promise<void>) => fn(tx),
  },
}));

mock.module('../src/backend/db/helpers', () => ({
  one: async (sql: string, params: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    statements.push({ sql: normalized, params });
    if (normalized.includes('sum(visits)')) return { total: '17741' };
    return null;
  },
  many: async (sql: string, params: unknown[] = []) => {
    statements.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
    return [];
  },
  exec: async (sql: string, params: unknown[] = []) => {
    statements.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
    return { count: 1 };
  },
  nowUnix: () => Math.floor(Date.now() / 1000),
  intParam: (value: string | undefined, fallback = 0) => Number(value ?? fallback) || fallback,
  pageParams: () => ({ page: 1, perPage: 20 }),
}));

mock.module('../src/backend/db/options', () => ({
  optionValue: async (name: string, fallback = '') => fallback,
  saveOption: async () => {},
  readOptionMap: async () => ({}),
  invalidateOptionCache: () => {},
}));

mock.module('../src/backend/geoip', () => ({
  lookupGeoIpCached: async () => null,
  lookupGeoIp: async () => null,
  lookupCurrentGeoIp: async () => null,
  normalizeGeoProvider: () => 'ipx' as const,
  publicIpForGeo: () => '',
  resetGeoIpCache: () => {},
}));

type Tracking = typeof import('../src/backend/services/tracking');
type Analytics = typeof import('../src/backend/services/analytics');

let tracking: Tracking;
let analytics: Analytics;

beforeAll(async () => {
  tracking = await import('../src/backend/services/tracking');
  analytics = await import('../src/backend/services/analytics');
});

function trackRequest(path: string) {
  return new Request('https://example.com' + path, {
    headers: { 'user-agent': chromeUa, 'x-real-ip': '203.0.113.9' },
  });
}

describe('读页面不写计数', () => {
  test('SSR 渲染不写站点浏览量', () => {
    statements.length = 0;
    txStatements.length = 0;
    for (let i = 0; i < 5; i++) tracking.bumpSiteViewOnRender(chromeUa);
    expect(statements).toHaveLength(0);
    expect(txStatements).toHaveLength(0);
  });

  test('SSR 读文章不写文章浏览量', async () => {
    statements.length = 0;
    txStatements.length = 0;
    expect(await tracking.bumpPostViewOnRead(41, { ip: '203.0.113.9', ua: chromeUa })).toBe(false);
    expect(await tracking.bumpPostViewOnRead(41, { ip: '203.0.113.9', ua: 'Googlebot/2.1 (+http://www.google.com/bot.html)' })).toBe(false);
    expect(statements).toHaveLength(0);
    expect(txStatements).toHaveLength(0);
  });
});

describe('/track 才是写计数的路径', () => {
  test('站点总浏览量与每日总数一起更新', async () => {
    txStatements.length = 0;
    const result = await tracking.trackPageView(trackRequest('/'), { path: '/' });
    expect(result.tracked).toBe(true);

    const totalUpdate = txStatements.find((s) => s.sql.includes('update ul_stats_global'));
    expect(totalUpdate).toBeTruthy();
    expect(String(totalUpdate?.sql)).toContain('total_views=total_views+1');

    const dailyTotal = txStatements.find((s) => s.sql.includes('insert into ul_stats_daily') && s.sql.includes("'_total'"));
    expect(dailyTotal).toBeTruthy();
  });

  test('文章页的浏览量与文章每日统计一起落库', async () => {
    txStatements.length = 0;
    const result = await tracking.trackPageView(trackRequest('/posts/hello-world'), { path: '/posts/hello-world' });
    expect(result.tracked).toBe(true);

    const postUpdate = txStatements.find((s) => s.sql.includes('update ul_posts set view_count'));
    expect(postUpdate).toBeTruthy();
    expect(String(postUpdate?.sql)).toContain('coalesce(view_count,0)+1');
    // 命中的是永久链接里的那个 slug
    expect(postUpdate?.params).toContain('hello-world');

    const visitorPost = txStatements.find((s) => s.sql.includes('insert into ul_stats_visitor_post_dates'));
    expect(visitorPost).toBeTruthy();

    const postDaily = txStatements.find((s) => s.sql.includes('insert into ul_stats_post_daily'));
    expect(postDaily).toBeTruthy();
  });

  test('非文章页不写文章浏览量', async () => {
    txStatements.length = 0;
    await tracking.trackPageView(trackRequest('/about'), { path: '/about' });
    expect(txStatements.filter((s) => s.sql.includes('update ul_posts set view_count'))).toHaveLength(0);
  });

  test('浏览量写入在同一个事务里 —— 半截失败不会留下半个计数', async () => {
    txStatements.length = 0;
    // 换个路径：同一访客的同一路径在去重窗口内只记一次
    await tracking.trackPageView(trackRequest('/posts/second-post'), { path: '/posts/second-post' });
    // 计数相关的语句都跑在 begin 里
    expect(txStatements.length).toBeGreaterThan(0);
    expect(txStatements.some((s) => s.sql.includes('pg_advisory_xact_lock'))).toBe(true);
  });
});

describe('站点总浏览量的读法', () => {
  test('读的是每日汇总里的 _total', async () => {
    statements.length = 0;
    expect(await analytics.siteTotalViews()).toBe(17741);
    expect(statements[0].sql).toContain('sum(visits)');
    expect(statements[0].sql).toContain("dimension = '_total'");
    expect(statements[0].sql).not.toContain('stats_global');
  });
});

describe('访客 IP 取自反代盖的头', () => {
  test('readVisitorFromRequest 取反代盖的客户端 IP，不是对端地址', () => {
    const request = new Request('https://example.com/archives/29', {
      headers: { 'x-real-ip': '198.51.100.7', 'x-forwarded-for': '10.0.0.1', 'user-agent': chromeUa },
    });
    expect(tracking.readVisitorFromRequest(request)).toEqual({ ip: '198.51.100.7', ua: chromeUa });
  });
});
