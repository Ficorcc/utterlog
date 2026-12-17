import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { table } from '../src/backend/config';
import { initDb, sql } from '../src/backend/db/client';
import { getPostNavigation } from '../src/backend/public-read';

/**
 * 文章页「再读一篇」那五个标签页的数据。
 *
 * 共享组件 PostNavigation 读的是接口返回的 related / random / popular /
 * category / feeds 五组，而接口一直只返回 prev / next —— 五个计数全是 0，
 * 整个区块（标签栏 + 卡片网格）根本不渲染：山映主题只剩一个标题头，
 * Azure 主题文章页底部同样空着。
 *
 * 这里断言的是「接口真的给出了这五组，而且每一组都带着拼链接要用的编号、
 * 不含当前文章、排序说得通」。
 */

const integration = process.env.UTTERLOG_INTEGRATION_DB === '1' ? describe : describe.skip;

const PREFIX = 'nav-tabs-test';
const TEST_EMAIL = 'nav-tabs-test@example.test';

integration('文章页的五个标签页', () => {
  let userId = 0;
  let categoryId = 0;
  let tagId = 0;
  let otherTagId = 0;
  const postIds: number[] = [];
  const metaIds: number[] = [];

  beforeAll(async () => {
    expect(await initDb()).toBe(true);
    const users = await sql.unsafe<{ id: number }[]>(
      `insert into ${table('users')} (username,email,password,role,status,created_at,updated_at)
       values ('nav-tabs-test','${TEST_EMAIL}','test','admin','active',0,0)
       on conflict (email) do update set username = excluded.username
       returning id`,
    );
    userId = Number(users[0].id);

    const metas = await sql.unsafe<{ id: number }[]>(
      `insert into ${table('metas')} (type, name, slug, count, created_at, updated_at)
       values
         ('category', '${PREFIX}-cat', '${PREFIX}-cat', 0, 0, 0),
         ('tag', '${PREFIX}-tag', '${PREFIX}-tag', 0, 0, 0),
         ('tag', '${PREFIX}-tag2', '${PREFIX}-tag2', 0, 0, 0)
       returning id`,
    );
    categoryId = Number(metas[0].id);
    tagId = Number(metas[1].id);
    otherTagId = Number(metas[2].id);
    for (const meta of metas) metaIds.push(Number(meta.id));

    // 三篇文章：跟当前文章同分类；其中一篇还同标签（应该排在相关文章最前），
    // 另一篇只有一个分类。
    const rows = await sql.unsafe<{ id: number }[]>(
      `insert into ${table('posts')}
       (title, slug, content, type, status, author_id, created_at, updated_at, published_at, display_id, comment_count, view_count)
       values
         ('${PREFIX} cur',  '${PREFIX}-cur',  'c', 'post', 'publish', $1::bigint, 1000, 1000, '2026-04-01 12:00:00', 910001, 0, 5),
         ('${PREFIX} same', '${PREFIX}-same', 's', 'post', 'publish', $1::bigint, 1001, 1001, '2026-04-02 12:00:00', 910002, 0, 9),
         ('${PREFIX} cat',  '${PREFIX}-cat',  't', 'post', 'publish', $1::bigint, 1002, 1002, '2026-04-03 12:00:00', 910003, 0, 7)
       returning id`,
      [userId],
    );
    for (const row of rows) postIds.push(Number(row.id));

    await sql.unsafe(
      `insert into ${table('relationships')} (post_id, meta_id, created_at)
       select t.post_id, t.meta_id, 0
         from (values ($1::bigint, $2::bigint), ($1::bigint, $3::bigint), ($1::bigint, $4::bigint),
                      ($5::bigint, $2::bigint), ($5::bigint, $3::bigint),
                      ($6::bigint, $2::bigint)) as t(post_id, meta_id)`,
      [postIds[0], categoryId, tagId, otherTagId, postIds[1], postIds[2]],
    );
  });

  afterAll(async () => {
    if (postIds.length) {
      await sql.unsafe(`delete from ${table('relationships')} where post_id = any($1::bigint[])`, [postIds]);
      await sql.unsafe(`delete from ${table('posts')} where id = any($1::bigint[])`, [postIds]);
    }
    if (metaIds.length) await sql.unsafe(`delete from ${table('metas')} where id = any($1::int[])`, [metaIds]);
    if (userId) await sql.unsafe(`delete from ${table('users')} where id = $1`, [userId]);
  });

  test('相关文章给出同分类同标签的那几篇，同标签更多的排前面', async () => {
    const nav = await getPostNavigation(postIds[0]);
    const titles = (nav.related as any[]).map((post) => post.title);

    expect(titles).toContain(`${PREFIX} same`);
    expect(titles).toContain(`${PREFIX} cat`);
    // 当前文章不在自己的相关列表里
    expect(titles).not.toContain(`${PREFIX} cur`);
    // 共享两个关系的那篇排在前面
    expect(titles.indexOf(`${PREFIX} same`)).toBeLessThan(titles.indexOf(`${PREFIX} cat`));
  });

  test('分类文章给出同分类的那些', async () => {
    const nav = await getPostNavigation(postIds[0]);
    const titles = (nav.category as any[]).map((post) => post.title);

    expect(titles).toContain(`${PREFIX} same`);
    expect(titles).toContain(`${PREFIX} cat`);
    expect(titles).not.toContain(`${PREFIX} cur`);
  });

  test('随机与热门都是数组，且不含当前文章', async () => {
    const nav = await getPostNavigation(postIds[0]);

    expect(Array.isArray(nav.random)).toBe(true);
    expect(Array.isArray(nav.popular)).toBe(true);
    expect((nav.random as any[]).map((p) => p.id)).not.toContain(postIds[0]);
    expect((nav.popular as any[]).map((p) => p.id)).not.toContain(postIds[0]);
  });

  test('每一篇都带着拼链接要用的对外编号', async () => {
    const nav = await getPostNavigation(postIds[0]);

    for (const key of ['related', 'random', 'popular', 'category'] as const) {
      for (const post of nav[key] as any[]) {
        expect(typeof post.display_id).toBe('number');
        expect(post.display_id).toBeGreaterThan(0);
        expect(typeof post.title).toBe('string');
        expect(typeof post.slug).toBe('string');
      }
    }
  });

  test('友链更新是数组，条目带标题、链接、站名和时间', async () => {
    const nav = await getPostNavigation(postIds[0]);

    expect(Array.isArray(nav.feeds)).toBe(true);
    for (const item of nav.feeds) {
      expect(typeof item.title).toBe('string');
      expect(typeof item.link).toBe('string');
      expect(typeof item.site_name).toBe('string');
      expect(typeof item.pub_date).toBe('number');
    }
  });
});
