import { describe, expect, mock, test } from 'bun:test';
import { renderToString } from 'react-dom/server';

// FootprintTimeline 里的 AppLink 依赖 TanStack Router 上下文，这里只替成普通 <a>，
// 不影响我们要断言的足迹连线 DOM。
mock.module('@/components/AppLink', () => ({
  default: ({ href, children, prefetch: _prefetch, ...props }: { href: string; children?: any; prefetch?: any; [key: string]: any }) => (
    <a href={href} {...props}>{children}</a>
  ),
}));

/**
 * 足迹页的箭头只指向「定位」（地图上的高德标记），不再连到其他文章卡片。
 * 用真实组件渲染出的 DOM 断言，防止旧的卡片间连线回归。
 */

const items = [
  {
    id: 1,
    href: '/posts/1',
    title: '岚山下海半日游',
    cover: '/uploads/1.jpg',
    location: '日照 · 中国',
    flag: 'https://flagcdn.io/flags/4x3/cn.svg',
    date: '2026-08-28',
    placeKey: 'cn|中国|日照',
    countryKey: 'cn',
    cityKey: 'cn|日照',
    order: 11,
  },
  {
    id: 2,
    href: '/posts/2',
    title: '秋色',
    cover: '/uploads/2.jpg',
    location: '临沂 · 中国',
    flag: 'https://flagcdn.io/flags/4x3/cn.svg',
    date: '2025-11-03',
    placeKey: 'cn|中国|临沂',
    countryKey: 'cn',
    cityKey: 'cn|临沂',
    order: 3,
  },
];

describe('足迹页箭头指向定位', () => {
  test('时间线不再画文章之间的连线，卡片带定位锚点', async () => {
    const FootprintTimeline = (await import('../src/web/components/blog/FootprintTimeline')).default;
    const html = renderToString(<FootprintTimeline items={items} activeItemId={1} />);

    expect(html).not.toContain('footprint-link-lines');
    expect(html).not.toContain('footprint-link-line');
    expect(html).not.toContain('footprint-link-arrow');
    expect(html).not.toContain('is-linkable');
    expect(html).toContain('data-footprint-id="1"');
    expect(html).toContain('data-footprint-id="2"');
    expect(html).toContain('footprint-card-location');
    expect(html).toContain('fa-location-dot');
    expect(html).toContain('is-active');
  });

  test('足迹页容器提供指向地图定位点的箭头层', async () => {
    const FootprintsClient = (await import('../src/web/components/pages/footprints/FootprintsClient')).default;
    const html = renderToString(
      <FootprintsClient
        initialRows={[
          {
            id: 1,
            post_id: 1,
            title: '岚山下海半日游',
            country_code: 'cn',
            country_name: '中国',
            city_name: '日照',
            latitude: 35.42,
            longitude: 119.53,
            visited_at: 1787856000,
          },
        ]}
        options={{ footprint_enabled: 'true', mapbox_access_token: 'pk.test', amap_js_api_key: 'amap.test' }}
      />,
    );

    expect(html).toContain('footprint-locate-wrap');
    expect(html).toContain('footprint-locate-line');
    expect(html).toContain('footprint-locate-arrow');
    expect(html).toContain('footprint-map-layer');
    expect(html).not.toContain('footprint-link-lines');
    expect(html).not.toContain('footprint-link-arrow');
    // 顶端与其它页面一致：标题栏右侧既有搜索，也有统一规格的统计 meta
    expect(html).toContain('footprint-search');
    expect(html).toContain('搜索城市、国家');
    expect(html).toContain('blog-page-title-meta');
    expect(html).toContain('个足迹');
  });
});
