import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { table } from '../src/backend/config';
import { initDb, sql } from '../src/backend/db/client';
import { createMomentComment } from '../src/backend/services/moments';
import { toggleCommentLike } from '../src/backend/services/comment-likes';
import { commentOwnerHash, editVisitorComment, PublicWriteError, resetLikeGuards } from '../src/backend/services/public-write';
import { syncJobStatusPayload } from '../src/backend/routes/compat';

/**
 * 匿名写接口的安全行为。
 *
 * 这些用例要真的落库才能验：说说评论的 status、is_admin，评论编辑的归属凭证，
 * 点赞的去重，sync job 状态的鉴权。
 */
const integration = process.env.UTTERLOG_INTEGRATION_DB === '1' ? describe : describe.skip;

const SYNC_TOKEN = 'sync-token-for-test';
const SITE_UUID = 'wp_test_site';
const OTHER_SITE_UUID = 'wp_other_site';

integration('匿名写接口的安全行为', () => {
  let userId = 0;
  let postId = 0;
  let momentId = 0;
  let commentId = 0;
  let jobId = '';

  beforeAll(async () => {
    expect(await initDb()).toBe(true);
    // 说说评论从 2026-12-30 起也要过验证码（与文章评论同一套）。这里测的是
    // 「落库状态 / 徽标 / 归属凭证」，不是验证码本身（那部分在
    // moment-comment-guard.test.ts 里用 mock 覆盖），所以把这台测试库里的
    // 验证码关掉，afterAll 再删掉这一行，不留痕。
    await sql.unsafe(
      `insert into ${table('options')} (name, value, created_at, updated_at)
       values ('comment_captcha_mode','off',extract(epoch from now())::bigint,extract(epoch from now())::bigint)
       on conflict (name) do update set value = 'off'`,
    );
    const users = await sql.unsafe<{ id: number }[]>(
      `insert into ${table('users')} (username,email,password,role,status,created_at,updated_at)
       values ('security-test','security-test@example.test','test','admin','active',0,0) returning id`,
    );
    userId = Number(users[0].id);
    const posts = await sql.unsafe<{ id: number }[]>(
      `insert into ${table('posts')}
       (title, slug, content, type, status, author_id, created_at, updated_at, published_at, comment_count)
       values ('security test post','security-test-post','test','post','publish',$1,
               extract(epoch from now())::bigint,extract(epoch from now())::bigint,now(),0)
       returning id`,
      [userId],
    );
    postId = Number(posts[0].id);
    const moments = await sql.unsafe<{ id: number }[]>(
      `insert into ${table('moments')} (content, author_id, visibility, created_at, updated_at)
       values ('security test moment',$1,'public',extract(epoch from now())::bigint,extract(epoch from now())::bigint)
       returning id`,
      [userId],
    );
    momentId = Number(moments[0].id);
    const comments = await sql.unsafe<{ id: number }[]>(
      `insert into ${table('comments')}
       (post_id, author_name, content, status, visitor_id, created_at, updated_at)
       values ($1,'security test','security test comment','approved','visitor-security-test',
               extract(epoch from now())::bigint,extract(epoch from now())::bigint)
       returning id`,
      [postId],
    );
    commentId = Number(comments[0].id);

    const tokenHash = await Bun.password.hash(SYNC_TOKEN, { algorithm: 'bcrypt' });
    await sql.unsafe(
      `insert into ${table('sync_sites')} (site_uuid, label, source_url, token_hash, platform, created_at, updated_at)
       values ($1,'test site','',$2,'wordpress',0,0), ($3,'other site','',$2,'wordpress',0,0)`,
      [SITE_UUID, tokenHash, OTHER_SITE_UUID],
    );
    jobId = `job_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
    await sql.unsafe(
      `insert into ${table('sync_jobs')} (job_id, site_uuid, status, stage, manifest, started_at)
       values ($1,$2,'running','import','{}'::jsonb,extract(epoch from now())::bigint)`,
      [jobId, SITE_UUID],
    );
  });

  afterAll(async () => {
    await sql.unsafe(`delete from ${table('options')} where name = 'comment_captcha_mode' and value = 'off'`);
    if (jobId) await sql.unsafe(`delete from ${table('sync_jobs')} where job_id = $1`, [jobId]);
    await sql.unsafe(`delete from ${table('sync_sites')} where site_uuid = any($1::text[])`, [[SITE_UUID, OTHER_SITE_UUID]]);
    if (commentId) await sql.unsafe(`delete from ${table('comments')} where id = $1`, [commentId]);
    if (momentId) await sql.unsafe(`delete from ${table('moments')} where id = $1`, [momentId]);
    if (postId) await sql.unsafe(`delete from ${table('posts')} where id = $1`, [postId]);
    if (userId) await sql.unsafe(`delete from ${table('users')} where id = $1`, [userId]);
    await sql.end({ timeout: 2 });
  });

  test('说说评论落库是待审状态', async () => {
    const created = await createMomentComment(momentId, {
      author_name: '匿名访客',
      author_email: 'visitor@example.test',
      content: '一条普通说说评论',
    });
    const rows = await sql.unsafe<{ status: string; is_admin: boolean }[]>(
      `select status, is_admin from ${table('moment_comments')} where id = $1`,
      [created.id],
    );
    expect(rows[0].status).toBe('pending');
    expect(rows[0].is_admin).toBe(false);
    await sql.unsafe(`delete from ${table('moment_comments')} where id = $1`, [created.id]);
  });

  test('填站长邮箱也拿不到博主徽标', async () => {
    const admin = await sql.unsafe<{ email: string }[]>(
      `select email from ${table('users')} where id = $1`,
      [userId],
    );
    const created = await createMomentComment(momentId, {
      author_name: '冒牌博主',
      author_email: admin[0].email,
      content: '冒充站长的评论',
    });
    const rows = await sql.unsafe<{ status: string; is_admin: boolean }[]>(
      `select status, is_admin from ${table('moment_comments')} where id = $1`,
      [created.id],
    );
    expect(rows[0].is_admin).toBe(false);
    expect(rows[0].status).toBe('pending');
    await sql.unsafe(`delete from ${table('moment_comments')} where id = $1`, [created.id]);
  });

  test('服务端确认的管理员身份才带博主徽标', async () => {
    const created = await createMomentComment(momentId, {
      author_name: '站长',
      author_email: 'owner@example.test',
      content: '站长自己发的评论',
    }, '', { isAdmin: true });
    const rows = await sql.unsafe<{ status: string; is_admin: boolean }[]>(
      `select status, is_admin from ${table('moment_comments')} where id = $1`,
      [created.id],
    );
    expect(rows[0].is_admin).toBe(true);
    await sql.unsafe(`delete from ${table('moment_comments')} where id = $1`, [created.id]);
  });

  test('匿名评论编辑：没有凭证改不了', async () => {
    await expect(editVisitorComment(commentId, { content: '偷偷改掉的评论内容' }))
      .rejects.toBeInstanceOf(PublicWriteError);
  });

  test('匿名评论编辑：只有服务端签发的凭证能改', async () => {
    const result = await editVisitorComment(commentId, { content: '第一次改正的评论内容' }, {
      cookieOwnerHash: commentOwnerHash('visitor-security-test'),
    });
    expect(result.id).toBe(commentId);
    const rows = await sql.unsafe<{ content: string }[]>(
      `select content from ${table('comments')} where id = $1`,
      [commentId],
    );
    expect(rows[0].content).toBe('第一次改正的评论内容');
  });

  test('匿名评论编辑：凭证对不上改不了', async () => {
    await expect(editVisitorComment(commentId, { content: '偷偷改掉的评论内容' }, {
      cookieOwnerHash: commentOwnerHash('别的访客'),
    })).rejects.toBeInstanceOf(PublicWriteError);
    await expect(editVisitorComment(commentId, { content: '偷偷改掉的评论内容' }, {
      cookieOwnerHash: 'forged-hash',
    })).rejects.toBeInstanceOf(PublicWriteError);
  });

  test('匿名评论编辑：编辑窗口从上一次编辑起算', async () => {
    await sql.unsafe(
      `update ${table('comments')} set updated_at = extract(epoch from now())::bigint - 300 where id = $1`,
      [commentId],
    );
    await expect(editVisitorComment(commentId, { content: '过期之后的修改' }, {
      cookieOwnerHash: commentOwnerHash('visitor-security-test'),
    })).rejects.toBeInstanceOf(PublicWriteError);
  });

  test('点赞：同一个 IP 短窗口内换 token 不新增记录', async () => {
    resetLikeGuards();
    const first = await toggleCommentLike(commentId, 'b'.repeat(32), '10.20.30.40');
    expect(first.liked).toBe(true);
    expect(first.like_count).toBe(1);
    const second = await toggleCommentLike(commentId, 'c'.repeat(32), '10.20.30.40');
    expect(second.like_count).toBe(1);
    const rows = await sql.unsafe<{ count: string }[]>(
      `select count(*)::text as count from ${table('comment_likes')} where comment_id = $1`,
      [commentId],
    );
    expect(Number(rows[0].count)).toBe(1);
    await sql.unsafe(`delete from ${table('comment_likes')} where comment_id = $1`, [commentId]);
  });

  test('sync job 状态：没有凭证读不到', async () => {
    await expect(syncJobStatusPayload('wordpress', jobId, {})).rejects.toBeInstanceOf(Error);
    await expect(syncJobStatusPayload('wordpress', jobId, { site_uuid: SITE_UUID, token: 'wrong-token' }))
      .rejects.toBeInstanceOf(Error);
  });

  test('sync job 状态：凭证对得上才返回', async () => {
    const job = await syncJobStatusPayload('wordpress', jobId, { site_uuid: SITE_UUID, token: SYNC_TOKEN });
    expect(String(job.job_id)).toBe(jobId);
    expect(String(job.site_uuid)).toBe(SITE_UUID);
  });

  test('sync job 状态：别的站点读不到这个 job', async () => {
    await expect(syncJobStatusPayload('wordpress', jobId, { site_uuid: OTHER_SITE_UUID, token: SYNC_TOKEN }))
      .rejects.toBeInstanceOf(Error);
  });
});
