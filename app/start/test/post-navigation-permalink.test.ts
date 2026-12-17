import { describe, expect, mock, test } from 'bun:test';
import { buildPermalink } from '../../shared/permalink';

/**
 * 文章页「上一篇 / 下一篇」的链接。
 *
 * 起因（2026-12-17 生产实测）：138 条上下篇链接里有 71 条跳错文章。
 * 邻居挑得是对的 —— 错在链接拼装：navigation 接口只返回了数据库主键，
 * 没返回对外编号 display_id，前端拼永久链接时只能退回用主键，而本站的
 * 永久链接是 /archives/%display_id%。主键跟编号不是一回事（草稿占负数号、
 * 留言板占 0、迁移时重排过），70 篇文章里只有 34 篇的主键刚好等于编号，
 * 其余的拼出来都指向别的文章 —— 有的落到不相干的文章，有的直接 404。
 *
 * 这里断言的是「接口给出的对象能拼出正确的链接」，而不是某一列字面量：
 * 少给 display_id，链接就会退回用主键，断言立刻失败。
 */

/** 当前文章：数据库主键 71、对外编号 70（两者不相等）。 */
const CURRENT = { id: 71, published_at: '2026-12-13T16:44:00', created_at: 1_797_151_563 };
/** 上一篇：数据库主键 70、对外编号 69。 */
const PREV = { id: 70, display_id: 69, title: '室性早搏', slug: '室性早搏', cover_url: null, published_at: '2026-12-09T11:46:00' };
/** 下一篇：数据库主键 72、对外编号 71。 */
const NEXT = { id: 72, display_id: 71, title: '再往前', slug: '再往前', cover_url: null, published_at: '2026-12-20T10:00:00' };

mock.module('../src/backend/db/helpers', () => ({
  // 桩得像真数据库：只把 SQL 里查出来的那几列交回去。
  // 这样「查询少查了 display_id」在测试里就会显形 —— 桩直接返回整行的话，
  // 少查一列这件事根本测不出来。
  one: async (sql: string) => {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    if (normalized.includes('select id, published_at, created_at')) return CURRENT;
    const selected = normalized.match(/select (.+?) from ul_posts/i);
    if (!selected) return null;
    const source = normalized.includes('desc') ? PREV : NEXT;
    const row: Record<string, unknown> = {};
    for (const column of selected[1].split(',').map((part) => part.trim())) {
      if (column in source) row[column] = source[column];
    }
    return row;
  },
  many: async () => [],
  exec: async () => ({ count: 1 }),
  nowUnix: () => 1_797_151_563,
  intParam: (value: string | undefined, fallback = 0) => Number(value ?? fallback) || fallback,
  pageParams: () => ({ page: 1, perPage: 20 }),
}));

mock.module('../src/backend/services/options', () => ({
  siteTimeZone: async () => 'Asia/Shanghai',
  readOptionMap: async () => ({}),
}));

const { getPostNavigation } = await import('../src/backend/public-read');

describe('文章页的上一篇/下一篇', () => {
  test('接口要给对外编号，没有它链接就会拼成数据库主键', async () => {
    const nav = await getPostNavigation(71);

    expect(nav.prev?.display_id).toBe(69);
    expect(nav.next?.display_id).toBe(71);
  });

  test('用站点现在的永久链接结构，上一篇的链接指向它的编号', async () => {
    const nav = await getPostNavigation(71);
    const href = buildPermalink(nav.prev as any, '/archives/%display_id%');

    // 拼错的时候这里是 /archives/70 —— 那是数据库主键，落点是「读一本书」自己
    expect(href).toBe('/archives/69');
  });

  test('下一篇同样按编号拼，不落回主键', async () => {
    const nav = await getPostNavigation(71);
    const href = buildPermalink(nav.next as any, '/archives/%display_id%');

    expect(href).toBe('/archives/71');
  });

  test('文章自己不能被选成邻居', async () => {
    const nav = await getPostNavigation(71);

    expect(nav.prev?.id).not.toBe(71);
    expect(nav.next?.id).not.toBe(71);
  });
});
