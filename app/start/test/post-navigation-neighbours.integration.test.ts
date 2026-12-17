import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { table } from '../src/backend/config';
import { initDb, sql } from '../src/backend/db/client';
import { getPostNavigation } from '../src/backend/public-read';

/**
 * 文章页「上一篇 / 下一篇」的邻居挑选。
 *
 * 这组用例必须真的落库才验得出来 —— 挑邻居的比较一旦把基准时间从库里取出来
 * 再传回去，时区就会在中间偷走 8 小时：
 *
 *   published_at 是 timestamp without time zone（站点墙上时间）。
 *   postgres.js 读它时当成一个时刻（进程时区，线上是 Asia/Shanghai），
 *   再当参数传回 PostgreSQL 时按会话时区（线上是 Etc/UTC）折算，
 *   一来一回少了 8 小时。基准比真实发布时间早 8 小时，跟它前后脚发布的那篇
 *   被当成「更晚」排除掉 —— 上一篇跨过一篇，下一篇反而跳回那一篇。
 *
 * 线上实测：70 篇文章里有 3 篇的上下篇各差一位，点进去是邻居的邻居。
 * 所以比较必须整条留在 SQL 里做。
 */

const integration = process.env.UTTERLOG_INTEGRATION_DB === '1' ? describe : describe.skip;

const SLUG_PREFIX = 'nav-neighbour-test';
const TEST_EMAIL = 'nav-neighbour-test@example.test';

integration('上一篇/下一篇的邻居挑选', () => {
  const ids: number[] = [];
  let userId = 0;

  beforeAll(async () => {
    expect(await initDb()).toBe(true);
    const users = await sql.unsafe<{ id: number }[]>(
      `insert into ${table('users')} (username,email,password,role,status,created_at,updated_at)
       values ('nav-neighbour-test','${TEST_EMAIL}','test','admin','active',0,0)
       on conflict (email) do update set username = excluded.username
       returning id`,
    );
    userId = Number(users[0].id);
    // 三篇挨着的文章：前后两篇跟中间那篇只差两秒 —— 时区一错，
    // 邻居就会跨过跟前一篇、或者跳回前一篇。
    const rows = await sql.unsafe<{ id: number }[]>(
      `insert into ${table('posts')}
       (title, slug, content, type, status, author_id, created_at, updated_at, published_at, display_id, comment_count)
       values
         ('nav a', '${SLUG_PREFIX}-a', 'a', 'post', 'publish', $1::bigint, 1000, 1000, '2026-03-01 12:00:00', 900001, 0),
         ('nav b', '${SLUG_PREFIX}-b', 'b', 'post', 'publish', $1::bigint, 1001, 1001, '2026-03-01 12:00:02', 900002, 0),
         ('nav c', '${SLUG_PREFIX}-c', 'c', 'post', 'publish', $1::bigint, 1002, 1002, '2026-03-01 12:00:04', 900003, 0)
       returning id`,
      [userId],
    );
    for (const row of rows) ids.push(Number(row.id));
  });

  afterAll(async () => {
    if (!ids.length) return;
    await sql.unsafe(`delete from ${table('posts')} where id = any($1::bigint[])`, [ids]);
    if (userId) await sql.unsafe(`delete from ${table('users')} where id = $1`, [userId]);
  });

  test('上一篇是紧挨着的前一篇，不跨过也不跳回', async () => {
    const nav = await getPostNavigation(ids[1]);

    expect(nav.prev?.title).toBe('nav a');
    expect(nav.next?.title).toBe('nav c');
  });

  test('同一时刻发布的两篇不互相吞掉', async () => {
    const same = await sql.unsafe<{ id: number }[]>(
      `insert into ${table('posts')}
       (title, slug, content, type, status, author_id, created_at, updated_at, published_at, display_id, comment_count)
       values ('nav d', '${SLUG_PREFIX}-d', 'd', 'post', 'publish', $1::bigint, 1003, 1003, '2026-03-01 12:00:02', 900004, 0)
       returning id`,
      [userId],
    );
    const sameId = Number(same[0].id);
    ids.push(sameId);
    try {
      const nav = await getPostNavigation(ids[1]);

      // b 和 d 是同一时刻发布的：b 的上一篇是 a（d 在它之后），下一篇是 d 或 c
      expect(nav.prev?.title).toBe('nav a');
      expect(['nav c', 'nav d']).toContain(nav.next?.title);
    } finally {
      await sql.unsafe(`delete from ${table('posts')} where id = $1`, [sameId]);
    }
  });

  test('邻居对象带着对外编号（拼永久链接要用）', async () => {
    const nav = await getPostNavigation(ids[1]);

    expect(nav.prev?.display_id).toBe(900001);
    expect(nav.next?.display_id).toBe(900003);
  });

  test('最早的一篇没有上一篇，最晚的一篇没有下一篇', async () => {
    const first = await getPostNavigation(ids[0]);
    const last = await getPostNavigation(ids[2]);

    expect(first.prev).toBeNull();
    expect(first.next?.title).toBe('nav b');
    expect(last.next).toBeNull();
    expect(last.prev?.title).toBe('nav b');
  });
});
