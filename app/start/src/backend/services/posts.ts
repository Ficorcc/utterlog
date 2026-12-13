import { config, table } from '../config';
import { sql } from '../db/client';
import { exec, many, nowUnix, one } from '../db/helpers';
import { optionValue, saveOption } from '../db/options';
import type { TransactionSql } from 'postgres';
import {
  DISPLAY_ID_REMAP_OPTION,
  parseDisplayIdRemap,
  rewriteInternalArchiveLinks,
  type DisplayIdRemap,
} from './display-id-links';
import { sendPostPublishedTelegram } from '../telegram';
import { sendPostPublishedWechat } from '../wechat';
import { readResolvedOptionMap } from './options';
import { publishedWallClockParts } from '../wall-clock';

/**
 * 能执行 SQL 的对象：全局连接与事务连接都算。
 *
 * 事务里的语句必须走同一个连接（tx），走全局连接就等于跑在事务外面 ——
 * 这正是「取号和写号不在一个事务里」这类问题的根源。
 */
type QueryRunner = Pick<TransactionSql, 'unsafe'>;

async function runnerMany<T extends Record<string, unknown>>(runner: QueryRunner, query: string, params: unknown[] = []) {
  return runner.unsafe<T[]>(query, params as any[]);
}

async function runnerOne<T extends Record<string, unknown>>(runner: QueryRunner, query: string, params: unknown[] = []) {
  const rows = await runner.unsafe<T[]>(query, params as any[]);
  return rows[0] || null;
}

export class PostServiceError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

const protectedColumns = new Set(['id']);
const updateProtectedColumns = new Set(['id', 'created_at', 'author_id']);

function simpleSlug(input: unknown) {
  const slug = String(input || '').trim().toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 180);
  return slug || crypto.randomUUID().slice(0, 8);
}

function stripMarkdownExcerpt(content: string, maxLen = 200) {
  let text = String(content || '');
  while (text.includes('```')) {
    const start = text.indexOf('```');
    const end = text.indexOf('```', start + 3);
    if (end < 0) {
      text = text.slice(0, start);
      break;
    }
    text = `${text.slice(0, start)}${text.slice(end + 3)}`;
  }
  text = text
    .replace(/!\[[^\]]*]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
    .replace(/[*_~`]/g, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && !line.startsWith('---') && !line.startsWith('>'))
    .join(' ')
    .trim();
  return [...text].slice(0, maxLen).join('');
}

/**
 * 文章字数：中文按字、英文按词（与 WP 原主题 footer_content_stats 同口径）。
 *
 * 这条规则是站点唯一的字数口径 —— 存稿、导入、同步重写、后台「重建统计」
 * 都必须走它，否则 posts.word_count 会各写各的，首页/页脚的总字数就成了
 * 几个互不相干的口径拼起来的数。
 */
export function contentWordCount(content: string) {
  const text = stripMarkdownExcerpt(content, Number.MAX_SAFE_INTEGER);
  const cjk = text.match(/[\u3400-\u9fff]/g)?.length || 0;
  const words = text.replace(/[\u3400-\u9fff]/g, ' ').match(/[A-Za-z0-9]+(?:[-'][A-Za-z0-9]+)*/g)?.length || 0;
  return cjk + words;
}

function normalizeJsonbValue(value: unknown) {
  if (value === undefined || value === null || value === '') return '{}';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function formatWallClockInTimeZone(date: Date, timeZone: string) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(date);
    const part = (type: string) => parts.find((item) => item.type === type)?.value || '00';
    return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}:${part('second')}`;
  } catch {
    return date.toISOString().slice(0, 19);
  }
}

async function siteWallClockNow() {
  const timeZone = (await optionValue('site_timezone', 'Asia/Shanghai')).trim() || 'Asia/Shanghai';
  return formatWallClockInTimeZone(new Date(), timeZone);
}

async function normalizePublishedAtInput(value: unknown) {
  if (typeof value !== 'string') return value;
  const input = value.trim();
  // Current admin sends the datetime-local wall-clock value unchanged. Older
  // tabs converted it with toISOString(), so repair only explicit UTC/offset
  // inputs before PostgreSQL drops their offset for a naive timestamp column.
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(input)) return value;
  const instant = new Date(input);
  if (Number.isNaN(instant.getTime())) return value;
  const timeZone = (await optionValue('site_timezone', 'Asia/Shanghai')).trim() || 'Asia/Shanghai';
  return formatWallClockInTimeZone(instant, timeZone);
}

export function normalizePostInput(body: Record<string, unknown>, forCreate = false) {
  const next = { ...body };
  if (forCreate && !next.type) next.type = 'post';
  if (!next.slug && next.title) next.slug = simpleSlug(next.title);
  if (typeof next.content === 'string') {
    next.word_count = contentWordCount(next.content);
    if (!String(next.excerpt || '').trim()) next.excerpt = stripMarkdownExcerpt(next.content, 200);
  }
  if (String(next.excerpt || '').trim()) next.ai_summary = String(next.excerpt || '').trim();
  if (Object.prototype.hasOwnProperty.call(next, 'meta')) next.meta = normalizeJsonbValue(next.meta);
  return next;
}

async function tableColumns(name: string) {
  const rows = await many<{ column_name: string }>(
    `select column_name from information_schema.columns where table_schema = 'public' and table_name = $1`,
    [table(name)],
  );
  return new Set(rows.map((row) => row.column_name));
}

/** 库里实际存在的表（迁移没跑到的老库会缺表，缺的那张只能跳过）。 */
async function existingTables(names: string[]) {
  const rows = await many<{ table_name: string }>(
    `select table_name from information_schema.tables where table_schema = 'public' and table_name = any($1::text[])`,
    [names.map((name) => table(name))],
  ).catch(() => []);
  return new Set(rows.map((row) => row.table_name));
}

async function syncPostsSequence() {
  await exec(
    `select setval(pg_get_serial_sequence($1, 'id'), greatest((select coalesce(max(id), 1) from ${table('posts')} where id > 0), 1), true)`,
    [table('posts')],
  ).catch(() => {});
}

async function nextPostId(runner: QueryRunner, publicPost: boolean) {
  const query = publicPost
    ? `select (coalesce(max(id), 0) + 1)::text as id from ${table('posts')} where id > 0`
    : `select (coalesce(min(id), 0) - 1)::text as id from ${table('posts')} where id < 0`;
  const row = await runnerOne<{ id: string }>(runner, query);
  return Number(row?.id || (publicPost ? 1 : -1));
}

/**
 * 正文里可能带编号链接的列。留言板的留言存在 comments 里，一并覆盖。
 */
const LINK_BEARING_COLUMNS: { table: string; column: string }[] = [
  { table: 'posts', column: 'content' },
  { table: 'posts', column: 'excerpt' },
  { table: 'comments', column: 'content' },
  { table: 'moments', column: 'content' },
  { table: 'moment_comments', column: 'content' },
];

/**
 * 编号（display_id）= 文章的对外编号，一经分配就固定。
 *
 * 编号跟数据库主键（id）分开：主键是历史遗留 —— 草稿用负数号、留言板线程占过
 * 一个正号，所以主键允许有洞。编号则是一条都不会变：发布一篇新文章，编号接着
 * 往下编（70、71……），前面 69 篇文章的编号和链接一律不动 —— 谁也不会因为
 * 后来发了新文章而点不开旧链接。
 *
 * 留言板是站内唯一另一个已发布条目（type='guestbook'），它的编号恒为 0，
 * 既不占号也不进文章数。
 *
 * resequenceDisplayIds() 是维护用的应急工具：真需要整体重排时手工跑一次，
 * 它会把正文里的站内编号链接一起改掉。平时不自动调用。
 */
export async function resequenceDisplayIds() {
  const posts = table('posts');
  const siteHost = await optionValue('site_url', '');
  let changed: DisplayIdRemap = {};
  await sql.begin(async (tx) => {
    await tx.unsafe(`select pg_advisory_xact_lock(hashtext($1))`, ['utterlog:post-id']);
    // 重排前的编号
    const before = await tx.unsafe<{ id: number; display_id: number }[]>(
      `select id, coalesce(display_id, 0) as display_id from ${posts}
        where type = 'post' and status = 'publish' and deleted_at = 0`,
    );
    // 先把编号挪到负数（唯一索引只覆盖 display_id > 0），再按发布时间重排 ——
    // 这样重排过程中不会撞上「同 type 下编号唯一」那条唯一索引。
    await tx.unsafe(
      `update ${posts} set display_id = -id where display_id > 0 and type = 'post' and status = 'publish'`,
    );
    await tx.unsafe(
      `with ordered as (
         select id, row_number() over (order by coalesce(published_at, to_timestamp(created_at)) asc, id asc)::int as n
           from ${posts} where type = 'post' and status = 'publish' and deleted_at = 0
       ) update ${posts} p set display_id = o.n from ordered o where p.id = o.id`,
    );
    // 重排后的编号
    const after = await tx.unsafe<{ id: number; display_id: number }[]>(
      `select id, coalesce(display_id, 0) as display_id from ${posts}
        where type = 'post' and status = 'publish' and deleted_at = 0`,
    );
    const afterById = new Map(after.map((row) => [Number(row.id), Number(row.display_id)]));
    const moved: DisplayIdRemap = {};
    for (const row of before) {
      const next = afterById.get(Number(row.id));
      const previous = Number(row.display_id);
      if (next && previous > 0 && next !== previous) moved[String(previous)] = next;
    }
    changed = moved;
    // 正文里的站内编号链接跟着改，否则链接会指到别的文章上。
    if (Object.keys(moved).length) {
      for (const target of LINK_BEARING_COLUMNS) {
        const name = table(target.table);
        const rows = await tx.unsafe<{ id: number; text: string }[]>(
          `select id, coalesce(${target.column}, '') as text from ${name}
            where coalesce(${target.column}, '') ~ '/archives/[0-9]+'`,
        ).catch(() => []);
        for (const row of rows) {
          const next = rewriteInternalArchiveLinks(row.text, moved, siteHost);
          if (next !== row.text) {
            await tx.unsafe(
              `update ${name} set ${target.column} = $1::text where id = $2`,
              [next, Number(row.id)],
            );
          }
        }
      }
    }
  }).catch(() => {});
  // 历史编号 → 当前编号：既给正文里「早于本次重排写的链接」做参照，
  // 也给以后要做的旧链接 301 跳转表留底。
  const previous = parseDisplayIdRemap(await optionValue(DISPLAY_ID_REMAP_OPTION, ''));
  if (Object.keys(previous).length && Object.keys(changed).length) {
    const merged: DisplayIdRemap = {};
    for (const [key, value] of Object.entries(previous)) {
      merged[key] = changed[String(value)] ?? value;
    }
    await saveOption(DISPLAY_ID_REMAP_OPTION, JSON.stringify(merged)).catch(() => {});
  }
}

function postColumnEntries(columns: Set<string>, data: Record<string, unknown>, includeId = false) {
  const blocked = includeId ? new Set<string>() : protectedColumns;
  return Object.entries(data).filter(([key]) => columns.has(key) && !blocked.has(key));
}

function postColumnPlaceholder(key: string, value: unknown, index: number) {
  const placeholder = `$${index + 1}`;
  // postgres.js encodes ISO-looking strings as timestamps. For PostgreSQL's
  // naive published_at column that silently shifts a Beijing wall-clock value
  // by eight hours, so bind strings as text before the explicit SQL cast.
  return key === 'published_at' && typeof value === 'string'
    ? `${placeholder}::text::timestamp without time zone`
    : placeholder;
}

/**
 * 分配下一个编号：接着当前最大编号往下编。
 *
 * 文章 ID 固定，所以新文章只能接在末尾 —— 已发布文章的链接永远不会被顶掉。
 * 取号与写号放在同一个事务里、加同一把 advisory lock，避免并发发布撞号。
 */
export async function assignNextDisplayId(postId: number) {
  return sql.begin(async (tx) => {
    await tx.unsafe(`select pg_advisory_xact_lock(hashtext($1))`, ['utterlog:post-id']);
    const next = await nextDisplayId(tx);
    await tx.unsafe(`update ${table('posts')} set display_id = $1 where id = $2`, [next, postId]);
    return next;
  });
}

/** 当前最大编号 + 1（调用方必须已经持有 utterlog:post-id 这把锁）。 */
async function nextDisplayId(runner: QueryRunner) {
  const rows = await runnerMany<{ id: string }>(
    runner,
    `select (coalesce(max(display_id), 0) + 1)::text as id from ${table('posts')} where display_id > 0`,
  );
  return Number(rows[0]?.id || 1);
}

async function createPostRecord(body: Record<string, unknown>, userId: number) {
  const columns = await tableColumns('posts');
  const now = nowUnix();
  const type = String(body.type || 'post');
  const status = String(body.status || 'draft');
  const publicPost = type === 'post' && status === 'publish';
  const data: Record<string, unknown> = {
    ...body,
    id: 0,
    // 编号接着往下编，不跟主键走。
    display_id: 0,
    type,
    status,
    author_id: body.author_id || userId || 1,
    created_at: body.created_at ?? now,
    updated_at: body.updated_at ?? now,
  };
  const entries = postColumnEntries(columns, data, true);
  const names = entries.map(([key]) => key);
  const values = entries.map(([key, value]) => key === 'meta' ? normalizeJsonbValue(value) : value ?? null);
  // 取号、写号、分配编号必须在同一个事务里：advisory xact lock 在 autocommit
  // 下语句一结束就释放，锁等于没加，并发发文章会算出同一个主键。
  const id = await sql.begin(async (tx) => {
    await tx.unsafe(`select pg_advisory_xact_lock(hashtext($1))`, ['utterlog:post-id']);
    const nextId = await nextPostId(tx, publicPost);
    const rowValues = values.map((value, index) => (names[index] === 'id' ? nextId : value));
    await tx.unsafe(
      `insert into ${table('posts')} (${names.join(', ')}) values (${entries.map(([key, value], index) => postColumnPlaceholder(key, value, index)).join(', ')})`,
      rowValues,
    );
    if (publicPost) {
      // 编号接在当前最大编号后面 —— 前面已发布文章的编号和链接一律不动。
      const displayId = await nextDisplayId(tx);
      await tx.unsafe(`update ${table('posts')} set display_id = $1 where id = $2`, [displayId, nextId]);
    }
    return nextId;
  });
  if (publicPost) await syncPostsSequence();
  return id;
}

async function updatePostColumns(id: number, body: Record<string, unknown>) {
  const columns = await tableColumns('posts');
  const entries = Object.entries({ ...body, updated_at: nowUnix() })
    .filter(([key]) => columns.has(key) && !updateProtectedColumns.has(key));
  if (entries.length === 0) return id;
  const values = entries.map(([key, value]) => key === 'meta' ? normalizeJsonbValue(value) : value ?? null);
  await exec(
    `update ${table('posts')} set ${entries.map(([key, value], index) => `${key} = ${postColumnPlaceholder(key, value, index)}`).join(', ')} where id = $${entries.length + 1}`,
    [...values, id],
  );
  return id;
}

async function updatePostRecord(postId: number, body: Record<string, unknown>) {
  const existing = await one<Record<string, unknown>>(`select * from ${table('posts')} where id = $1`, [postId]);
  if (!existing) throw new PostServiceError(404, 'NOT_FOUND', '文章不存在');
  const finalType = String(body.type || existing.type || 'post');
  const finalStatus = String(body.status || existing.status || 'draft');
  if (existing.status === 'draft' && finalStatus === 'publish' && !body.published_at && !existing.published_at) {
    body.published_at = await siteWallClockNow();
  }
  if (postId < 0 && finalType === 'post' && finalStatus === 'publish') {
    const columns = await tableColumns('posts');
    const data: Record<string, unknown> = {
      ...existing,
      ...body,
      id: 0,
      // 编号同样接在当前最大编号后面。
      display_id: 0,
      type: finalType,
      status: finalStatus,
      updated_at: nowUnix(),
    };
    const entries = postColumnEntries(columns, data, true);
    const names = entries.map(([key]) => key);
    const values = entries.map(([key, value]) => key === 'meta' ? normalizeJsonbValue(value) : value ?? null);
    // 关联表里可能没有的表（老库迁移没跑全）只能跳过，不能让发布整条失败。
    const relationTables = ['relationships', 'post_footprints', 'post_meta', 'comments'];
    const presentRelations = await existingTables(relationTables);
    // 草稿转发布是「取号 → 改 slug → 插新行 → 改关联 → 删旧行 → 分配编号」，
    // 分成几条独立语句做的话，任一步失败都会留下重复文章或孤儿关系。
    // 整段放进同一个事务：要么全成，要么全不成。
    const newId = await sql.begin(async (tx) => {
      await tx.unsafe(`select pg_advisory_xact_lock(hashtext($1))`, ['utterlog:post-id']);
      const nextId = await nextPostId(tx, true);
      await tx.unsafe(`update ${table('posts')} set slug = $1 where id = $2`, [`__draft_released_${Math.abs(postId)}_${Date.now()}`, postId]);
      const rowValues = values.map((value, index) => (names[index] === 'id' ? nextId : value));
      await tx.unsafe(
        `insert into ${table('posts')} (${names.join(', ')}) values (${entries.map(([key, value], index) => postColumnPlaceholder(key, value, index)).join(', ')})`,
        rowValues,
      );
      for (const relTable of relationTables) {
        if (!presentRelations.has(table(relTable))) continue;
        // 这里不吞错：关联没搬过去就等于文章分类丢了，必须让整件事回滚。
        await tx.unsafe(`update ${table(relTable)} set post_id = $1 where post_id = $2`, [nextId, postId]);
      }
      await tx.unsafe(`delete from ${table('posts')} where id = $1`, [postId]);
      const displayId = await nextDisplayId(tx);
      await tx.unsafe(`update ${table('posts')} set display_id = $1 where id = $2`, [displayId, nextId]);
      return nextId;
    });
    await syncPostsSequence();
    return newId;
  }
  await updatePostColumns(postId, { ...body, type: finalType, status: finalStatus });
  // 已发布文章的编号固定：改发布日期、改标题都不会动它的编号和链接。
  return postId;
}

async function ensureMetaIn(runner: QueryRunner, type: 'category' | 'tag', name: string) {
  const cleanName = name.trim();
  if (!cleanName) return 0;
  const now = nowUnix();
  const rows = await runnerMany<{ id: number }>(
    runner,
    `insert into ${table('metas')} (name, slug, type, count, created_at, updated_at)
     values ($1,$2,$3,0,$4,$4)
     on conflict (slug, type) do update set name = excluded.name, updated_at = excluded.updated_at
     returning id`,
    [cleanName, simpleSlug(cleanName), type, now],
  );
  return rows[0]?.id || 0;
}

async function defaultCategoryId(runner: QueryRunner) {
  const slug = String(await optionValue('default_category', '') || '').trim();
  if (slug) {
    const configured = await runnerOne<{ id: number }>(
      runner,
      `select id from ${table('metas')} where slug = $1 and type = 'category' limit 1`, [slug],
    ).catch(() => null);
    if (configured?.id) return Number(configured.id);
  }
  const existing = await runnerOne<{ id: number }>(
    runner,
    `select id from ${table('metas')} where type = 'category' order by id asc limit 1`,
  ).catch(() => null);
  return existing?.id ? Number(existing.id) : ensureMetaIn(runner, 'category', '日常');
}

async function refreshMetaCounts() {
  await exec(
    `update ${table('metas')} m set count = coalesce((select count(*) from ${table('relationships')} r where r.meta_id = m.id), 0)
     where m.type in ('category', 'tag')`,
  ).catch(() => {});
}

async function savePostRelationships(postId: number, body: Record<string, unknown>) {
  const hasCategories = Object.prototype.hasOwnProperty.call(body, 'category_ids');
  const hasTags = Object.prototype.hasOwnProperty.call(body, 'tag_names');
  if (!hasCategories && !hasTags) return;
  // 「先删后插」必须在一个事务里：分成两条语句的话，中途失败文章的分类
  // 就被清空了，而且没有任何报错。
  await sql.begin(async (tx) => {
    const existing = await runnerMany<{ id: number; type: string }>(
      tx,
      `select m.id, m.type from ${table('relationships')} r join ${table('metas')} m on m.id = r.meta_id
       where r.post_id = $1 and m.type in ('category', 'tag')`, [postId],
    ).catch(() => []);
    await tx.unsafe(
      `delete from ${table('relationships')} where post_id = $1 and meta_id in (select id from ${table('metas')} where type in ('category', 'tag'))`,
      [postId],
    );
    const metaIds = new Set<number>();
    if (hasCategories && Array.isArray(body.category_ids)) {
      for (const raw of body.category_ids) {
        const id = Number(raw);
        if (Number.isFinite(id) && id > 0) metaIds.add(id);
      }
    } else {
      for (const meta of existing) if (meta.type === 'category') metaIds.add(Number(meta.id));
    }
    if (![...metaIds].some((id) => id > 0)) {
      const fallback = await defaultCategoryId(tx);
      if (fallback) metaIds.add(fallback);
    }
    if (hasTags && Array.isArray(body.tag_names)) {
      for (const raw of body.tag_names) {
        const id = await ensureMetaIn(tx, 'tag', String(raw || ''));
        if (id) metaIds.add(id);
      }
    } else {
      for (const meta of existing) if (meta.type === 'tag') metaIds.add(Number(meta.id));
    }
    for (const metaId of metaIds) {
      await tx.unsafe(
        `insert into ${table('relationships')} (post_id, meta_id, created_at) values ($1,$2,$3) on conflict do nothing`,
        [postId, metaId, nowUnix()],
      );
    }
  });
  await refreshMetaCounts();
}

async function savePostMeta(postId: number, body: Record<string, unknown>) {
  if (!Object.prototype.hasOwnProperty.call(body, 'meta')) return;
  await exec(`update ${table('posts')} set meta = $1::jsonb, updated_at = $2 where id = $3`, [normalizeJsonbValue(body.meta), nowUnix(), postId]);
}

async function savePostEpisodes(postId: number, body: Record<string, unknown>) {
  if (!Array.isArray(body.episodes)) return;
  const now = nowUnix();
  await exec(`delete from ${table('post_episodes')} where post_id = $1`, [postId]);
  let index = 0;
  for (const raw of body.episodes) {
    if (!raw || typeof raw !== 'object') continue;
    const episode = raw as Record<string, unknown>;
    index += 1;
    await exec(
      `insert into ${table('post_episodes')}
       (post_id, episode_no, title, video_url, embed_url, platform, alt_sources, duration, cover_url, sort_order, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$11)`,
      [postId, Number(episode.episode_no || index), String(episode.title || ''), String(episode.video_url || ''),
        String(episode.embed_url || ''), String(episode.platform || ''), JSON.stringify(Array.isArray(episode.alt_sources) ? episode.alt_sources : []),
        Number(episode.duration || 0), String(episode.cover_url || ''), Number(episode.sort_order ?? index), now],
    );
  }
}

function numberOrNull(value: unknown) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function parseVisitedAt(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.floor(value);
  const text = String(value || '').trim();
  if (!text) return 0;
  if (/^\d+$/.test(text)) return Number(text);
  const parsed = Date.parse(text.includes('T') ? text : `${text}T00:00:00`);
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0;
}

async function upsertFootprintPlace(input: Record<string, unknown>) {
  const countryName = String(input.country_name || '').trim();
  const countryCode = String(input.country_code || '').trim().toUpperCase();
  const cityName = String(input.city_name || '').trim();
  if (!countryName && !countryCode && !cityName) return 0;
  const existing = await one<{ id: number }>(
    `select id from ${table('footprint_places')} where lower(coalesce(country_code,'')) = lower($1)
     and lower(coalesce(country_name,'')) = lower($2) and lower(coalesce(city_name,'')) = lower($3) limit 1`,
    [countryCode, countryName, cityName],
  );
  const now = nowUnix();
  const latitude = numberOrNull(input.latitude);
  const longitude = numberOrNull(input.longitude);
  const coverUrl = String(input.cover_url || '').trim();
  if (existing?.id) {
    await exec(
      `update ${table('footprint_places')} set country_name=$1, country_code=$2, city_name=$3,
       latitude=coalesce($4, latitude), longitude=coalesce($5, longitude),
       cover_url=case when $6 != '' then $6 else cover_url end, updated_at=$7 where id=$8`,
      [countryName, countryCode, cityName, latitude, longitude, coverUrl, now, existing.id],
    );
    return existing.id;
  }
  const inserted = await one<{ id: number }>(
    `insert into ${table('footprint_places')}
     (country_name, country_code, city_name, latitude, longitude, cover_url, visit_count, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,0,$7,$7) returning id`,
    [countryName, countryCode, cityName, latitude, longitude, coverUrl, now],
  );
  return inserted?.id || 0;
}

async function upsertFootprintRoute(value: unknown) {
  const name = String(value || '').trim();
  if (!name) return 0;
  const existing = await one<{ id: number }>(`select id from ${table('footprint_routes')} where lower(name)=lower($1) limit 1`, [name]);
  if (existing?.id) return existing.id;
  const inserted = await one<{ id: number }>(
    `insert into ${table('footprint_routes')} (name, slug, description, sort_order, created_at, updated_at)
     values ($1,$2,'',0,$3,$3) returning id`, [name, simpleSlug(name), nowUnix()],
  );
  return inserted?.id || 0;
}

async function refreshFootprintVisitCount(placeId: number) {
  if (!placeId) return;
  await exec(
    `update ${table('footprint_places')} set visit_count =
     (select count(distinct post_id) from ${table('post_footprints')} where place_id = $1), updated_at = $2 where id = $1`,
    [placeId, nowUnix()],
  ).catch(() => {});
}

async function savePostFootprints(postId: number, body: Record<string, unknown>) {
  if (!Array.isArray(body.footprints)) return;
  const oldPlaces = await many<{ place_id: number }>(
    `select coalesce(place_id,0) as place_id from ${table('post_footprints')} where post_id = $1`, [postId],
  ).catch(() => []);
  await exec(`delete from ${table('post_footprints')} where post_id = $1`, [postId]);
  const touched = new Set<number>(oldPlaces.map((row) => Number(row.place_id || 0)).filter(Boolean));
  const now = nowUnix();
  for (const raw of body.footprints) {
    if (!raw || typeof raw !== 'object') continue;
    const input = raw as Record<string, unknown>;
    let placeId = Number(input.place_id || 0);
    if (!placeId) placeId = await upsertFootprintPlace(input);
    let routeId = Number(input.route_id || 0);
    if (!routeId) routeId = await upsertFootprintRoute(input.route_name);
    if (placeId) touched.add(placeId);
    await exec(
      `insert into ${table('post_footprints')}
       (post_id, place_id, route_id, visited_at, route_order, keywords, note, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$8)`,
      [postId, placeId || null, routeId || 0, parseVisitedAt(input.visited_at), Number(input.route_order || 0),
        String(input.keywords || '').trim(), String(input.note || '').trim(), now],
    );
  }
  for (const placeId of touched) await refreshFootprintVisitCount(placeId);
}

async function savePostExtras(postId: number, body: Record<string, unknown>) {
  await savePostRelationships(postId, body);
  await savePostMeta(postId, body);
  await savePostEpisodes(postId, body);
  await savePostFootprints(postId, body);
}

export function postPath(post: Record<string, unknown>, template: string, timeZone: string) {
  const rawDate = post.published_at || (Number(post.created_at || 0) > 0 ? new Date(Number(post.created_at) * 1000) : new Date());
  // published_at 是 `timestamp without time zone`，存的是站点墙上时间。
  // postgres.js 按进程本地时区把它读成 Date（服务器 UTC），再按站点时区换算
  // 会凭空多出 8 小时，日期型固定链接（/%year%/%month%/%day%/）就指到错的日子。
  const parts = publishedWallClockParts(rawDate, timeZone);
  const pad2 = (value: number) => String(value).padStart(2, '0');
  const path = (template.trim() || '/posts/%postname%')
    .replace(/%postname%/g, encodeURIComponent(String(post.slug || post.id || '')))
    .replace(/%post_id%/g, String(post.id || ''))
    .replace(/%display_id%/g, String(post.display_id || post.id || ''))
    .replace(/%year%/g, parts ? String(parts.year) : '')
    .replace(/%month%/g, parts ? pad2(parts.month) : '')
    .replace(/%day%/g, parts ? pad2(parts.day) : '')
    .replace(/%category%/g, encodeURIComponent(String(post.category_slug || 'uncategorized')));
  return path.startsWith('/') ? path : `/${path}`;
}

async function notifyPublished(postId: number, wasPublished: boolean) {
  if (wasPublished) return;
  const options: Record<string, string> = await readResolvedOptionMap(false).catch(() => ({}));
  const post = await one<Record<string, unknown>>(
    `select p.*, coalesce((select m.slug from ${table('relationships')} r join ${table('metas')} m on m.id = r.meta_id
     where r.post_id = p.id and m.type = 'category' order by m.id asc limit 1), '') as category_slug
     from ${table('posts')} p where p.id = $1`, [postId],
  ).catch(() => null);
  if (!post || post.status !== 'publish' || (post.type && post.type !== 'post')) return;
  const path = postPath(post, options.permalink_structure || '/posts/%postname%', options.site_timezone || 'Asia/Shanghai');
  const origin = String(options.site_url || config.appUrl || '').replace(/\/+$/, '');
  void sendPostPublishedTelegram({ title: String(post.title || '未命名文章'), url: origin ? `${origin}${path}` : path });
  void sendPostPublishedWechat({ title: String(post.title || '未命名文章'), url: origin ? `${origin}${path}` : path });
}

export async function createPost(body: Record<string, unknown>, userId: number) {
  const normalized = normalizePostInput(body, true);
  if (normalized.published_at) normalized.published_at = await normalizePublishedAtInput(normalized.published_at);
  if (normalized.status === 'publish' && !normalized.published_at) normalized.published_at = await siteWallClockNow();
  const id = await createPostRecord(normalized, userId);
  await savePostExtras(id, normalized);
  await notifyPublished(id, false);
  return id;
}

export async function updatePost(id: number, body: Record<string, unknown>) {
  if (!Number.isInteger(id) || id === 0) throw new PostServiceError(400, 'BAD_REQUEST', '文章 ID 无效');
  const before = await one<{ status: string }>(`select status from ${table('posts')} where id = $1`, [id]);
  if (!before) throw new PostServiceError(404, 'NOT_FOUND', '文章不存在');
  const normalized = normalizePostInput(body);
  if (normalized.published_at) normalized.published_at = await normalizePublishedAtInput(normalized.published_at);
  const nextId = await updatePostRecord(id, normalized);
  await savePostExtras(nextId, normalized);
  await notifyPublished(nextId, before.status === 'publish');
  return nextId;
}

export async function deletePost(id: number) {
  if (!Number.isInteger(id) || id === 0) throw new PostServiceError(400, 'BAD_REQUEST', '文章 ID 无效');
  const existing = await one<{ id: number }>(`select id from ${table('posts')} where id = $1`, [id]);
  if (!existing) throw new PostServiceError(404, 'NOT_FOUND', '文章不存在');
  const footprintPlaces = await many<{ place_id: number }>(
    `select coalesce(place_id,0) as place_id from ${table('post_footprints')} where post_id = $1`, [id],
  ).catch(() => []);
  const relations = ['relationships', 'comments', 'post_episodes', 'post_footprints'];
  const presentRelations = await existingTables(relations);
  // 关联表 + 主表必须一起删：分成 5 条语句删的话，中途失败会留下孤儿关系，
  // 或者文章删不掉、关联还挂着。
  await sql.begin(async (tx) => {
    for (const relation of relations) {
      if (!presentRelations.has(table(relation))) continue;
      await tx.unsafe(`delete from ${table(relation)} where post_id = $1`, [id]);
    }
    await tx.unsafe(`delete from ${table('posts')} where id = $1`, [id]);
  });
  await refreshMetaCounts();
  for (const row of footprintPlaces) await refreshFootprintVisitCount(Number(row.place_id || 0));
}
