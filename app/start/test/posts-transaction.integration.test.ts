import { beforeAll, describe, expect, test } from 'bun:test';
import { initDb, sql } from '../src/backend/db/client';
import { createPost, deletePost, updatePost } from '../src/backend/services/posts';

/**
 * 发文章 / 草稿转发布的事务语义。
 *
 * 这些行为只能在真库上验（没有数据库就没有事务可言），所以按仓库既有做法
 * 用环境变量开关，并且强制要求跑在一次性测试库上：
 *
 *   DB_NAME=utterlog_test bun test app/start/test/posts-transaction.integration.test.ts
 *
 * 断言的是行为，不是源码文本：
 *   - 并发发文章拿到不同的主键和编号（原来锁在事务外，等于没加）；
 *   - 草稿转发布时关系跟着搬走；
 *   - 搬关系失败时整件事回滚，不留下重复文章或半截数据。
 */
const integration = process.env.UTTERLOG_TRANSACTION_INTEGRATION_DB === '1' ? describe : describe.skip;

integration('post publishing transactions', () => {
  let userId = 0;

  beforeAll(async () => {
    const [row] = await sql<{ name: string }[]>`select current_database() as name`;
    if (!/test/i.test(row?.name || '')) {
      throw new Error('Transaction integration tests require a disposable database whose name contains "test"');
    }
    await initDb();
    await sql`delete from ${sql('ul_users')} where username = 'worker-test'`;
    const [user] = await sql<{ id: number }[]>`
      insert into ${sql('ul_users')} (username, email, password)
      values ('worker-test', 'worker-test@example.test', 'x')
      returning id`;
    userId = Number(user?.id || 0);
    await sql`delete from ${sql('ul_relationships')}`;
    await sql`delete from ${sql('ul_posts')} where author_id = ${userId}`;
  }, 30_000);

  test('concurrent publishes get distinct ids and display ids', async () => {
    const ids = await Promise.all(Array.from({ length: 5 }, (_, index) => createPost({
      title: `并发文章 ${index}`,
      slug: `concurrent-${index}-${Date.now()}`,
      content: '并发',
      status: 'publish',
      type: 'post',
    }, userId)));
    expect(new Set(ids).size).toBe(5);
    const rows = await sql<{ id: number; display_id: number }[]>`
      select id, coalesce(display_id,0) as display_id from ${sql('ul_posts')} where id = any(${ids})`;
    expect(rows.length).toBe(5);
    expect(new Set(rows.map((row) => Number(row.display_id))).size).toBe(5);
  });

  test('publishing a draft moves its relationships to the new post', async () => {
    const [meta] = await sql<{ id: number }[]>`
      insert into ${sql('ul_metas')} (name, slug, type, count, created_at, updated_at)
      values ('事务分类', 'tx-category', 'category', 0, 0, 0)
      on conflict (slug, type) do update set name = excluded.name
      returning id`;
    const draftId = await createPost({
      title: '草稿',
      slug: `draft-${Date.now()}`,
      content: '草稿内容',
      status: 'draft',
      type: 'post',
      category_ids: [Number(meta.id)],
    }, userId);
    expect(draftId).toBeLessThan(0);

    const publishedId = await updatePost(draftId, { status: 'publish' });
    expect(publishedId).toBeGreaterThan(0);
    expect(publishedId).not.toBe(draftId);

    const [old] = await sql<{ id: number }[]>`select id from ${sql('ul_posts')} where id = ${draftId}`;
    expect(old).toBeUndefined();
    const relations = await sql<{ post_id: number }[]>`
      select post_id from ${sql('ul_relationships')} where post_id = ${publishedId}`;
    expect(relations.length).toBe(1);
  });

  test('a failure while moving relationships rolls the whole conversion back', async () => {
    const [meta] = await sql<{ id: number }[]>`
      insert into ${sql('ul_metas')} (name, slug, type, count, created_at, updated_at)
      values ('回滚分类', 'rollback-category', 'category', 0, 0, 0)
      on conflict (slug, type) do update set name = excluded.name
      returning id`;
    const draftId = await createPost({
      title: '会失败的草稿',
      slug: `rollback-draft-${Date.now()}`,
      content: '草稿内容',
      status: 'draft',
      type: 'post',
      category_ids: [Number(meta.id)],
    }, userId);
    const before = await sql<{ count: string }[]>`select count(*)::text as count from ${sql('ul_posts')}`;

    await sql`
      create function public.worker_reject_relationship_move() returns trigger language plpgsql as $$
      begin
        raise exception 'test failure while moving relationships';
      end $$`;
    await sql`
      create trigger worker_reject_relationship_move before update on ${sql('ul_relationships')}
      for each row execute function public.worker_reject_relationship_move()`;
    try {
      await expect(updatePost(draftId, { status: 'publish' })).rejects.toThrow();
    } finally {
      await sql`drop trigger if exists worker_reject_relationship_move on ${sql('ul_relationships')}`;
      await sql`drop function if exists public.worker_reject_relationship_move()`;
    }

    // 草稿还在（没被换成新文章），也没有多出半截的新文章。
    const [draft] = await sql<{ id: number; status: string }[]>`
      select id, status from ${sql('ul_posts')} where id = ${draftId}`;
    expect(draft?.status).toBe('draft');
    const after = await sql<{ count: string }[]>`select count(*)::text as count from ${sql('ul_posts')}`;
    expect(after[0]?.count).toBe(before[0]?.count);
    const relations = await sql<{ post_id: number }[]>`
      select post_id from ${sql('ul_relationships')} where post_id = ${draftId}`;
    expect(relations.length).toBe(1);
  });

  test('deleting a post removes its relationships in the same transaction', async () => {
    const [meta] = await sql<{ id: number }[]>`
      insert into ${sql('ul_metas')} (name, slug, type, count, created_at, updated_at)
      values ('删除分类', 'delete-category', 'category', 0, 0, 0)
      on conflict (slug, type) do update set name = excluded.name
      returning id`;
    const postId = await createPost({
      title: '待删除',
      slug: `to-delete-${Date.now()}`,
      content: '内容',
      status: 'publish',
      type: 'post',
      category_ids: [Number(meta.id)],
    }, userId);

    await deletePost(postId);

    const [row] = await sql<{ id: number }[]>`select id from ${sql('ul_posts')} where id = ${postId}`;
    expect(row).toBeUndefined();
    const relations = await sql<{ post_id: number }[]>`
      select post_id from ${sql('ul_relationships')} where post_id = ${postId}`;
    expect(relations.length).toBe(0);
  });
});
