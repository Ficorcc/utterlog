import { beforeAll, describe, expect, mock, test } from 'bun:test';

/**
 * sitemap 里不能有必然 404 的路径。
 *
 * 背景（2026-12-12 审计实测）：
 *   1. /goods 的独立页面早已下线，好物板块并进了关于页
 *      （web/components/pages/about/AboutContent.tsx 的 GoodsSection）。
 *      但 sitemap 的静态路径列表里还留着 /goods —— 抓一次 404 一次。
 *   2. 标签页只收「下面还有文章」的：count=0 的标签点进去是 404
 *      （标签页取不到文章就 notFound），写进 sitemap 等于自曝死链。
 *
 * 这两条都在 sitemapXmlResponse() 里，所以在这里锁住。
 */

/** 记录后端实际发出的 SQL，用来断言过滤条件确实下到了数据库那一层。 */
const capturedQueries: string[] = [];

mock.module('../src/backend/db/helpers', () => ({
  one: async () => null,
  many: async (query: string) => {
    capturedQueries.push(query);
    // 文章查询：本次不测文章，只测静态路径与标签
    if (query.includes('p.display_id')) return [];
    // 标签/分类查询
    if (query.includes('slug, type, updated_at')) {
      return [
        { slug: 'workbuddy', type: 'tag', updated_at: 1_700_000_000, created_at: 1_700_000_000 },
        { slug: 'travel', type: 'category', updated_at: 1_700_000_000, created_at: 1_700_000_000 },
      ];
    }
    return [];
  },
  exec: async () => ({ count: 0 }),
  nowUnix: () => 1_700_000_000,
  intParam: (value: string | undefined, fallback = 0) => Number(value ?? fallback) || fallback,
  pageParams: () => ({ page: 1, perPage: 20 }),
}));

mock.module('../src/backend/services/options', () => ({
  readResolvedOptionMap: async () => ({ site_url: 'https://example.test' }),
  readOptionMap: async () => ({ site_url: 'https://example.test' }),
  isSensitiveOptionName: () => false,
  optionValue: async (_name: string, fallback = '') => fallback,
}));

let content: typeof import('../src/backend/routes/content');

beforeAll(async () => {
  content = await import('../src/backend/routes/content');
});

describe('sitemap 的 URL 集合', () => {
  test('不包含已下线的独立 /goods 页面（好物并进了关于页）', async () => {
    const response = await content.sitemapXmlResponse();
    const xml = await response.text();
    expect(xml).toContain('https://example.test/about');
    expect(xml).not.toContain('https://example.test/goods');
    expect(xml).not.toContain('/goods<');
  });

  test('标签与分类的过滤条件带上 count > 0（零文章标签不进 sitemap）', async () => {
    capturedQueries.length = 0;
    await content.sitemapXmlResponse();
    const metaQuery = capturedQueries.find((query) => query.includes('slug, type, updated_at'));
    expect(metaQuery).toBeTruthy();
    expect(String(metaQuery)).toContain('count > 0');
  });

  test('有文章的标签照常出现在 sitemap 里', async () => {
    const response = await content.sitemapXmlResponse();
    const xml = await response.text();
    expect(xml).toContain('https://example.test/tags/workbuddy');
    expect(xml).toContain('https://example.test/categories/travel');
  });
});
