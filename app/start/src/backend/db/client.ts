import postgres, { type TransactionSql } from 'postgres';
import { existsSync, readFileSync } from 'node:fs';
import { config, table } from '../config';
import { schemaCandidates } from '../paths';

export const POSTGRES_MAJOR = 19;

export const sql = postgres({
  host: config.dbHost,
  port: config.dbPort,
  database: config.dbName,
  username: config.dbUser,
  password: config.dbPassword || undefined,
  // Preserve v3 parameter typing for existing imports that write Dates to timestamp columns.
  infer: true,
  max: 20,
  // idle_timeout / max_lifetime 都设 0 = 关掉这两个回收定时器。
  //
  // 为什么要关：postgres.js 的 timer() 在「连接空闲到期」或「连接满 30 分钟」
  // 时会调 end() 把连接关掉，而 end() 会把这条连接上**正在跑的查询一起拒掉** ——
  // bun 抛出来的是 DOMException AbortError("The connection was closed.")，
  // 落到 TanStack Start 就是 "TanStack Start request error"，该请求直接 500，
  // 用户侧表现就是「页面打不开」（2026-12-06 线上实测：服务重启后 6.5 小时里
  // 撞了 2 次，18:22 与 20:38 各一次，都是这条错）。
  //
  // 本站是低流量个人站、PG 跑在本机 docker 里，20 条连接常驻几乎不耗资源
  // （PG max_connections=100，服务端内存 8G），换来的是不再随机 500。
  // 真出现连接被 PG 断开（PG 重启等）的情况，驱动会自己把坏连接踢出池子、
  // 重建新连接，那属于真正的故障，本来就该报错而不是被吞掉。
  idle_timeout: 0,
  max_lifetime: 0,
  connect_timeout: 10,
});

export async function dbReady() {
  if (!config.dbUser || !config.dbName) return false;
  try {
    await sql`select 1`;
    return true;
  } catch {
    return false;
  }
}

export async function tableExists(name: string) {
  const rows = await sql<{ exists: boolean }[]>`
    select exists(
      select from information_schema.tables
      where table_schema = 'public' and table_name = ${name}
    )`;
  return rows[0]?.exists === true;
}

export function splitSqlStatements(raw: string) {
  const statements: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  let dollarTag = '';

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1] || '';

    if (inLineComment) {
      current += ch;
      if (ch === '\n') inLineComment = false;
      continue;
    }

    if (inBlockComment) {
      current += ch;
      if (ch === '*' && next === '/') {
        current += next;
        i++;
        inBlockComment = false;
      }
      continue;
    }

    if (dollarTag) {
      current += ch;
      if (raw.startsWith(dollarTag, i)) {
        current += raw.slice(i + 1, i + dollarTag.length);
        i += dollarTag.length - 1;
        dollarTag = '';
      }
      continue;
    }

    if (inSingle) {
      current += ch;
      if (ch === "'" && next === "'") {
        current += next;
        i++;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }

    if (inDouble) {
      current += ch;
      if (ch === '"' && next === '"') {
        current += next;
        i++;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }

    if (ch === '-' && next === '-') {
      current += ch + next;
      i++;
      inLineComment = true;
      continue;
    }

    if (ch === '/' && next === '*') {
      current += ch + next;
      i++;
      inBlockComment = true;
      continue;
    }

    if (ch === "'") {
      current += ch;
      inSingle = true;
      continue;
    }

    if (ch === '"') {
      current += ch;
      inDouble = true;
      continue;
    }

    if (ch === '$') {
      const match = raw.slice(i).match(/^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/);
      if (match) {
        dollarTag = match[0];
        current += dollarTag;
        i += dollarTag.length - 1;
        continue;
      }
    }

    if (ch === ';') {
      const statement = current.trim();
      if (statement && !statement.split('\n').every((line) => line.trim().startsWith('--') || line.trim() === '')) {
        statements.push(statement);
      }
      current = '';
      continue;
    }

    current += ch;
  }

  const tail = current.trim();
  if (tail && !tail.split('\n').every((line) => line.trim().startsWith('--') || line.trim() === '')) {
    statements.push(tail);
  }
  return statements;
}

async function bootstrapSchemaIfFresh(tx: TransactionSql) {
  const [existing] = await tx<{ exists: boolean }[]>`
    select to_regclass(${`public.${table('users')}`}) is not null as exists`;
  if (existing?.exists) return false;

  const schemaPath = schemaCandidates().find((path) => existsSync(path));
  if (!schemaPath) throw new Error('Cannot initialize database: schema.sql is missing');
  const raw = readFileSync(schemaPath, 'utf8').replace(/\bul_/g, config.dbPrefix);
  for (const statement of splitSqlStatements(raw)) {
    try {
      await tx.unsafe(statement);
    } catch (err) {
      const preview = statement.replace(/\s+/g, ' ').slice(0, 180);
      throw new Error(`schema bootstrap failed near: ${preview}`, { cause: err });
    }
  }
  return true;
}

async function dropLegacyIndex(tx: TransactionSql, name: string, relation: string, onlyNonUnique = false) {
  const [index] = await tx`select 1 from pg_index
    where indexrelid = to_regclass(${`public.${name}`}) and indrelid = to_regclass(${`public.${relation}`})
      and (not ${onlyNonUnique} or not indisunique)`;
  if (index) await tx`drop index ${tx(`public.${name}`)}`;
}

async function runCoreMigrations(sql: TransactionSql, fresh: boolean) {
  await sql`create extension if not exists vector`;
  await sql.unsafe(`alter table ${table('posts')} add column if not exists embedding vector(1536)`);
  await sql.unsafe(`create index if not exists idx_posts_embedding on ${table('posts')} using hnsw (embedding vector_cosine_ops)`);
  await sql.unsafe(`alter table ${table('posts')} add column if not exists word_count integer default 0`);
  await sql.unsafe(`alter table ${table('posts')} add column if not exists ai_questions text`);
  await sql.unsafe(`alter table ${table('posts')} add column if not exists ai_summary text`);
  await sql.unsafe(`alter table ${table('posts')} add column if not exists meta jsonb not null default '{}'::jsonb`);
  await sql.unsafe(`alter table ${table('posts')} drop column if exists post_meta`);
  await sql.unsafe(`alter table ${table('posts')} add column if not exists source_site_uuid varchar(80) default ''`);
  await sql.unsafe(`alter table ${table('posts')} add column if not exists source_id varchar(100) default ''`);
  await sql.unsafe(`alter table ${table('posts')} add column if not exists source_type varchar(32) default ''`);
  await sql.unsafe(`alter table ${table('comments')} add column if not exists source_site_uuid varchar(80) default ''`);
  await sql.unsafe(`alter table ${table('comments')} add column if not exists source_type varchar(32) default ''`);
  await sql.unsafe(`alter table ${table('metas')} add column if not exists source_site_uuid varchar(80) default ''`);
  await sql.unsafe(`alter table ${table('metas')} add column if not exists source_type varchar(32) default ''`);
  await sql.unsafe(`alter table ${table('metas')} add column if not exists source_id varchar(100) default ''`);
  await sql.unsafe(`alter table ${table('media')} add column if not exists source_site_uuid varchar(80) default ''`);
  await sql.unsafe(`alter table ${table('media')} add column if not exists source_type varchar(32) default ''`);
  await sql.unsafe(`alter table ${table('media')} add column if not exists source_id varchar(100) default ''`);
  await sql.unsafe(`alter table ${table('links')} add column if not exists source_site_uuid varchar(80) default ''`);
  await sql.unsafe(`alter table ${table('links')} add column if not exists source_type varchar(32) default ''`);
  await sql.unsafe(`alter table ${table('links')} add column if not exists source_id varchar(100) default ''`);
  // 抓回来存在本地的站点图标，跟用户手填的 logo 分开放：手填的优先级更高，
  // 抓取覆盖它就把人工设置弄丢了。
  await sql.unsafe(`alter table ${table('links')} add column if not exists icon_url varchar(500) default ''`);
  await sql.unsafe(`alter table ${table('links')} add column if not exists icon_fetched_at bigint default 0`);
  // 友链彩色标签（参照「碎言」的 ♀女性 / <>技术 / ☕生活 / 🧠思想 / 👍推荐），
  // 逗号分隔预设键或自定义标签名，后台多选维护、前台渲染彩色图标。
  await sql.unsafe(`alter table ${table('links')} add column if not exists tags varchar(200) not null default ''`);
  await sql.unsafe(`create unique index if not exists idx_posts_sync_provenance on ${table('posts')} (source_site_uuid, source_type, source_id) where source_site_uuid != ''`);
  await sql.unsafe(`create unique index if not exists idx_comments_sync_provenance on ${table('comments')} (source_site_uuid, source_type, source_id) where source_site_uuid != ''`);
  await sql.unsafe(`create unique index if not exists idx_metas_sync_provenance on ${table('metas')} (source_site_uuid, source_type, source_id) where source_site_uuid != ''`);
  await sql.unsafe(`create unique index if not exists idx_links_sync_provenance on ${table('links')} (source_site_uuid, source_type, source_id) where source_site_uuid != ''`);
  await dropLegacyIndex(sql, 'idx_media_sync_provenance', table('media'));
  await sql.unsafe(`alter table ${table('users')} add column if not exists reset_token varchar(64) default ''`);
  await sql.unsafe(`alter table ${table('users')} add column if not exists reset_token_expires_at bigint default 0`);
  await sql.unsafe(`alter table ${table('users')} add column if not exists totp_secret varchar(64) default ''`);
  await sql.unsafe(`alter table ${table('users')} add column if not exists totp_enabled boolean default false`);
  await sql.unsafe(`alter table ${table('users')} add column if not exists totp_backup_codes text default ''`);
  // 令牌版本：登出 / 改密码 / 找回密码重置时 +1，之前签发的令牌全部作废。
  await sql.unsafe(`alter table ${table('users')} add column if not exists token_version integer not null default 0`);
  await sql.unsafe(`alter table ${table('media')} add column if not exists exif_data text default ''`);
  await sql.unsafe(`alter table ${table('comments')} add column if not exists is_ai_reply boolean not null default false`);
  // 「设为精选」的时刻：featured 只是个开关，updated_at 又会被任意编辑刷新，
  // 精选榜要按「什么时候被精选」排序，只能另记一列。
  await sql.unsafe(`alter table ${table('comments')} add column if not exists featured_at bigint not null default 0`);
  await sql.unsafe(`create index if not exists idx_comments_featured_at on ${table('comments')} (featured_at desc) where featured = true`);
  // 老库里已经标了精选的评论还没有精选时刻，用 updated_at 近似补一次（只补没补过的）。
  await sql.unsafe(`update ${table('comments')} set featured_at = updated_at where featured = true and featured_at = 0 and updated_at > 0`);
  // access_logs 的这几列只存在于全新安装的 schema.sql，老库升上来一直没有补过。
  // 缺任意一列，/track 的插入就会整条事务失败，访客明细和统计一起停摆。
  await sql.unsafe(`alter table if exists ${table('access_logs')} add column if not exists ip_masked varchar(50) default ''`);
  await sql.unsafe(`alter table if exists ${table('access_logs')} add column if not exists referer_host varchar(200) default ''`);
  await sql.unsafe(`alter table if exists ${table('access_logs')} add column if not exists duration integer default 0`);
  await sql.unsafe(`alter table if exists ${table('access_logs')} add column if not exists guid varchar(64) default ''`);
  await sql.unsafe(`alter table if exists ${table('access_logs')} add column if not exists visitor_id varchar(64) default ''`);
  await sql.unsafe(`alter table if exists ${table('access_logs')} add column if not exists fingerprint varchar(64) default ''`);
  // 热路径索引：这几列每页都在查，历史库里却一条索引都没有（索引是手工加的，
  // 仓库里没有 → 重建机器就丢了）。全部 create index if not exists，重复执行无副作用。
  await sql.unsafe(`create index if not exists idx_comments_visitor_id on ${table('comments')} (visitor_id)`);
  await sql.unsafe(`create index if not exists idx_comments_author_ip on ${table('comments')} (author_ip)`);
  // 邮箱查询一律是 lower(author_email) = $1，所以索引建在表达式上。
  await sql.unsafe(`create index if not exists idx_comments_author_email on ${table('comments')} (lower(author_email))`);
  await sql.unsafe(`create index if not exists idx_media_url on ${table('media')} (url)`);
  // 统计维度索引：后台的「按浏览器 / 操作系统 / 设备类型 / 来源域名」分组
  // 都是全表扫，access_logs 的行数会一直涨 —— 这四列没有索引时，分组统计
  // 的耗时随日志量线性变慢。全部 create index if not exists，重复执行无副作用。
  await sql.unsafe(`create index if not exists idx_access_browser on ${table('access_logs')} (browser)`);
  await sql.unsafe(`create index if not exists idx_access_os on ${table('access_logs')} (os)`);
  await sql.unsafe(`create index if not exists idx_access_device_type on ${table('access_logs')} (device_type)`);
  await sql.unsafe(`create index if not exists idx_access_referer_host on ${table('access_logs')} (referer_host)`);
  await sql.unsafe(`create index if not exists idx_posts_display_id on ${table('posts')} (type, display_id) where display_id > 0`);
  // 唯一索引建不出来时（老库里真有两行同 type 同编号）不能让整个启动失败 ——
  // 编号唯一性还有 advisory lock 兜着，这里退化成普通索引即可。
  await sql.unsafe(`do $$
  begin
    if exists (select 1 from ${table('posts')} where display_id > 0 group by type, display_id having count(*) > 1) then
      raise notice 'skip idx_posts_display_id_unique: duplicate (type, display_id) rows exist';
    else
      execute 'create unique index if not exists idx_posts_display_id_unique on ${table('posts')} (type, display_id) where display_id > 0';
    end if;
  end $$`);
  await sql.unsafe(`create table if not exists ${table('ai_comment_queue')} (
    id serial primary key,
    comment_id integer not null references ${table('comments')}(id) on delete cascade,
    post_id integer not null,
    comment_text text not null,
    ai_reply text not null default '',
    status varchar(20) not null default 'pending',
    created_at bigint not null,
    processed_at bigint not null default 0,
    error_msg varchar(500),
    reviewer_id integer not null default 0,
    ai_audit_passed boolean,
    ai_audit_confidence real,
    ai_audit_reason text
  )`);
  await sql.unsafe(`create index if not exists idx_ai_comment_queue_status on ${table('ai_comment_queue')} (status, created_at desc)`);

  // 说说评论：与文章评论（ul_comments，post_id 非空）分离的轻量表。
  await sql.unsafe(`create table if not exists ${table('moment_comments')} (
    id serial primary key,
    moment_id integer not null references ${table('moments')}(id) on delete cascade,
    author_name varchar(80) not null,
    author_email varchar(200) not null default '',
    author_url varchar(500) not null default '',
    content text not null,
    status varchar(20) not null default 'pending',
    visitor_id varchar(64) not null default '',
    author_ip varchar(64) not null default '',
    created_at bigint not null
  )`);
  // 列的默认值必须是 pending：默认值是 approved 时，任何一处忘了显式写
  // status 的插入都会「发出去就公开」，绕过审核。已有表要单独改默认值。
  await sql.unsafe(`alter table ${table('moment_comments')} alter column status set default 'pending'`);
  await sql.unsafe(`create index if not exists idx_moment_comments_moment on ${table('moment_comments')} (moment_id, created_at asc)`);
  // 博主凭邮箱识别（免登录）：说说评论的发布者若是站长本人则带徽标
  await sql.unsafe(`alter table ${table('moment_comments')} add column if not exists is_admin boolean not null default false`);
  // 说说评论的来源 IP：黑名单按 IP 拦（2026-12-30 之前这张表压根不记 IP，
  // 被黑名单命中也查不出是谁发的）。默认空串，老数据不受影响。
  await sql.unsafe(`alter table ${table('moment_comments')} add column if not exists author_ip varchar(64) not null default ''`);

  // 订阅外部 JSON 聚合源（lilog / 允赫聚合等）与抓到的条目。
  // 条目按 (source_id, guid) 唯一，展示时与 RSS 条目按 link 归一化跨源去重。
  await sql.unsafe(`create table if not exists ${table('feed_external_sources')} (
    id serial primary key,
    kind varchar(20) not null default 'json_api',
    name varchar(80) not null default '',
    api_url varchar(500) not null,
    enabled boolean not null default true,
    last_fetched_at bigint not null default 0,
    created_at bigint not null default 0
  )`);
  await sql.unsafe(`create unique index if not exists idx_feed_external_sources_url on ${table('feed_external_sources')} (api_url)`);
  await sql.unsafe(`create table if not exists ${table('feed_external_items')} (
    id serial primary key,
    source_id integer not null references ${table('feed_external_sources')}(id) on delete cascade,
    title varchar(500) not null default '',
    link varchar(800) not null default '',
    description text not null default '',
    pub_date bigint not null default 0,
    guid varchar(800) not null default '',
    site_name varchar(200) not null default '',
    created_at bigint not null default 0
  )`);
  await sql.unsafe(`create unique index if not exists idx_feed_external_items_guid on ${table('feed_external_items')} (source_id, guid)`);
  await sql.unsafe(`create index if not exists idx_feed_external_items_pub on ${table('feed_external_items')} (pub_date desc)`);
  // comment_id 要唯一：原来的去重是「先查后插」，两步之间没有锁，并发重复提交
  // （双击 / 客户端重试）会给同一条评论生成两次回复。换成唯一索引 + insert 端
  // on conflict do nothing，数据库层兜底。先清掉可能已存在的重复行（保留最早的）。
  await sql.unsafe(`delete from ${table('ai_comment_queue')} a using ${table('ai_comment_queue')} b
    where a.comment_id = b.comment_id and a.id > b.id`);
  await dropLegacyIndex(sql, 'idx_ai_comment_queue_comment', table('ai_comment_queue'), true);
  await sql.unsafe(`create unique index if not exists idx_ai_comment_queue_comment on ${table('ai_comment_queue')} (comment_id)`);
  // 外键补齐：本文件的 create table 带 references … on delete cascade，但全新安装
  // 走的是 schema.sql，那份没有外键 —— 硬删评论后队列行原地残留，点「发布」会插出
  // 一条 parent 指向已删评论的回复。先清孤儿再补约束（老库新库都在这里统一）。
  await sql.unsafe(`delete from ${table('ai_comment_queue')} q
    where not exists (select 1 from ${table('comments')} c where c.id = q.comment_id)`);
  // 老库的队列表是 create table 建的，自带内联 references（约束名 *_comment_id_fkey）；
  // 只有全新安装走 schema.sql 的才缺。所以判据是「表上有没有任何外键」，
  // 不能只查自己起的名字 —— 那样会在老库上叠出第二条重复约束（线上踩过）。
  await sql.unsafe(`do $$
  declare fk_count int;
  begin
    select count(*) into fk_count from information_schema.table_constraints
    where table_name = '${table('ai_comment_queue')}' and constraint_type = 'FOREIGN KEY';
    if fk_count = 0 then
      alter table ${table('ai_comment_queue')}
        add constraint ${table('ai_comment_queue')}_comment_fk
        foreign key (comment_id) references ${table('comments')}(id) on delete cascade;
    elsif fk_count > 1 then
      -- 修掉此前重复加上的那条（保留原生的 *_comment_id_fkey）
      alter table ${table('ai_comment_queue')}
        drop constraint if exists ${table('ai_comment_queue')}_comment_fk;
    end if;
  end $$`);
  await sql.unsafe(`create table if not exists ${table('post_episodes')} (
    id serial primary key,
    post_id integer not null references ${table('posts')}(id) on delete cascade,
    episode_no integer not null default 1,
    title varchar(200) not null default '',
    video_url text not null default '',
    embed_url text not null default '',
    platform varchar(50) not null default '',
    alt_sources jsonb not null default '[]'::jsonb,
    duration integer not null default 0,
    cover_url text not null default '',
    sort_order integer not null default 0,
    created_at integer not null default 0,
    updated_at integer not null default 0
  )`);
  await sql.unsafe(`create index if not exists idx_post_episodes_post on ${table('post_episodes')} (post_id)`);
  await sql.unsafe(`create table if not exists ${table('sync_sites')} (
    id serial primary key,
    site_uuid varchar(80) not null unique,
    label varchar(160) not null default '',
    source_url text not null default '',
    token_hash text not null default '',
    disabled boolean not null default false,
    platform varchar(20) not null default 'wordpress',
    last_seen_at bigint not null default 0,
    created_at bigint not null default 0,
    updated_at bigint not null default 0
  )`);
  await sql.unsafe(`create table if not exists ${table('sync_jobs')} (
    id serial primary key,
    job_id varchar(80) not null unique,
    site_uuid varchar(80) not null default '',
    status varchar(30) not null default 'running',
    stage varchar(50) not null default 'import',
    manifest jsonb not null default '{}'::jsonb,
    counts jsonb not null default '{}'::jsonb,
    media_total integer not null default 0,
    media_done integer not null default 0,
    posts_rewritten integer not null default 0,
    error_message text,
    started_at bigint not null default 0,
    finished_at bigint
  )`);
  await sql.unsafe(`create table if not exists ${table('sync_batches')} (
    id serial primary key,
    job_id varchar(80) not null,
    resource varchar(40) not null,
    batch_no integer not null,
    received_at bigint not null default 0,
    item_count integer not null default 0,
    unique (job_id, resource, batch_no)
  )`);
  await sql.unsafe(`create table if not exists ${table('sync_id_map')} (
    id serial primary key,
    job_id varchar(80) not null,
    site_uuid varchar(80) not null,
    resource varchar(40) not null,
    source_id varchar(120) not null,
    local_id integer not null,
    unique (site_uuid, resource, source_id)
  )`);
  await sql.unsafe(`create table if not exists ${table('sync_media_queue')} (
    id serial primary key,
    job_id varchar(80) not null,
    original_url text not null,
    status varchar(20) not null default 'pending',
    new_url text not null default '',
    new_media_id integer not null default 0,
    attempts integer not null default 0,
    error_message text,
    created_at bigint not null default 0,
    completed_at bigint not null default 0,
    unique (job_id, original_url)
  )`);
  await sql.unsafe(`create index if not exists idx_sync_jobs_site on ${table('sync_jobs')} (site_uuid, started_at desc)`);
  await sql.unsafe(`create index if not exists idx_sync_batches_job on ${table('sync_batches')} (job_id)`);
  await sql.unsafe(`create index if not exists idx_sync_media_queue_job on ${table('sync_media_queue')} (job_id, status)`);
  await sql.unsafe(`create table if not exists ${table('footprint_places')} (
    id serial primary key,
    country_name varchar(128) not null default '',
    country_code varchar(8) not null default '',
    city_name varchar(128) not null default '',
    latitude double precision,
    longitude double precision,
    cover_url text not null default '',
    visit_count integer not null default 0,
    created_at bigint not null default 0,
    updated_at bigint not null default 0
  )`);
  await sql.unsafe(`create table if not exists ${table('footprint_routes')} (
    id serial primary key,
    name varchar(160) not null default '',
    slug varchar(180) not null default '',
    description text not null default '',
    sort_order integer not null default 0,
    created_at bigint not null default 0,
    updated_at bigint not null default 0
  )`);
  await sql.unsafe(`create table if not exists ${table('post_footprints')} (
    id serial primary key,
    post_id integer not null references ${table('posts')}(id) on delete cascade,
    place_id integer references ${table('footprint_places')}(id) on delete cascade,
    route_id integer not null default 0,
    visited_at bigint not null default 0,
    route_order integer not null default 0,
    keywords text not null default '',
    note text not null default '',
    created_at bigint not null default 0,
    updated_at bigint not null default 0
  )`);
  await sql.unsafe(`alter table ${table('post_footprints')} alter column place_id drop not null`);
  await sql.unsafe(`create index if not exists idx_footprint_places_country_city on ${table('footprint_places')} (lower(country_code), lower(city_name), lower(country_name))`);
  await sql.unsafe(`create index if not exists idx_footprint_places_visit on ${table('footprint_places')} (visit_count desc, updated_at desc)`);
  await sql.unsafe(`create unique index if not exists idx_footprint_routes_name on ${table('footprint_routes')} (lower(name)) where name != ''`);
  await sql.unsafe(`create index if not exists idx_post_footprints_post on ${table('post_footprints')} (post_id)`);
  await sql.unsafe(`create index if not exists idx_post_footprints_place on ${table('post_footprints')} (place_id)`);
  await sql.unsafe(`create index if not exists idx_post_footprints_route on ${table('post_footprints')} (route_id, route_order)`);
  await sql.unsafe(`create table if not exists ${table('stats_global')} (
    id integer primary key,
    total_views bigint not null default 0,
    total_uniques bigint not null default 0,
    first_event_at bigint not null default 0,
    updated_at bigint not null default 0
  )`);
  await sql.unsafe(`insert into ${table('stats_global')} (id) values (1) on conflict do nothing`);
  await sql.unsafe(`create table if not exists ${table('stats_daily')} (
    date date not null,
    dimension varchar(20) not null,
    dim_value varchar(255) not null,
    dim_extra varchar(80) not null default '',
    visits integer not null default 0,
    unique_visitors integer not null default 0,
    primary key (date, dimension, dim_value, dim_extra)
  )`);
  await sql.unsafe(`create index if not exists idx_stats_daily_date on ${table('stats_daily')} (date)`);
  await sql.unsafe(`create index if not exists idx_stats_daily_dim on ${table('stats_daily')} (dimension, date)`);
  await sql.unsafe(`create table if not exists ${table('stats_visitor_dates')} (
    visitor_id varchar(80) not null,
    date date not null,
    primary key (visitor_id, date)
  )`);
  await sql.unsafe(`create index if not exists idx_stats_visitor_dates_date on ${table('stats_visitor_dates')} (date)`);
  await sql.unsafe(`create table if not exists ${table('stats_post_daily')} (
    post_id integer not null,
    date date not null,
    views integer not null default 0,
    unique_visitors integer not null default 0,
    primary key (post_id, date)
  )`);
  await sql.unsafe(`create index if not exists idx_stats_post_daily_date on ${table('stats_post_daily')} (date)`);
  await sql.unsafe(`create index if not exists idx_stats_post_daily_post on ${table('stats_post_daily')} (post_id, date)`);
  await sql.unsafe(`create table if not exists ${table('stats_visitor_post_dates')} (
    visitor_id varchar(80) not null,
    post_id integer not null,
    date date not null,
    primary key (visitor_id, post_id, date)
  )`);
  await sql.unsafe(`create index if not exists idx_stats_visitor_post_dates_post on ${table('stats_visitor_post_dates')} (post_id, date)`);
  await sql.unsafe(`create index if not exists idx_stats_visitor_post_dates_date on ${table('stats_visitor_post_dates')} (date)`);
  // 说说点赞 / 评论点赞 / 私密评论是本站自定义的三块表结构，上游 v3.0.0 没有。
  // 放在 `if (fresh) return;` **之前**：全新安装时 schema.sql 里未必有这几张表
  // （或者列不全），迁移必须照跑一次。
  await sql.unsafe(`create table if not exists ${table('moment_likes')} (
    moment_id integer not null references ${table('moments')}(id) on delete cascade,
    visitor_token varchar(64) not null,
    created_at integer not null default 0,
    primary key (moment_id, visitor_token)
  )`);
  // 评论点赞（原站评论区的「♡ 点赞」）：每个访客一个 token，
  // 主键 (comment_id, visitor_token) 保证同一个人重复点不会插出多行。
  // ul_comments.like_count 是冗余计数，写入时一起维护，列表页直接读它。
  await sql.unsafe(`create table if not exists ${table('comment_likes')} (
    comment_id integer not null references ${table('comments')}(id) on delete cascade,
    visitor_token varchar(64) not null,
    created_at integer not null default 0,
    primary key (comment_id, visitor_token)
  )`);
  await sql.unsafe(`create index if not exists idx_comment_likes_comment on ${table('comment_likes')} (comment_id)`);
  // 私密评论：仅站长与作者本人可见，其余访客只看到打码骨架。
  await sql.unsafe(`alter table ${table('comments')} add column if not exists is_private boolean not null default false`);
  await sql.unsafe(`create index if not exists idx_comments_private on ${table('comments')} (post_id, is_private)`);

  // 上游 v3.0.0：全新安装时 schema.sql 已经是最终形态，后面这些「老库清理」
  // （删旧表、删残留 option）不用跑。放在本站自定义表结构之后，两者互不影响。
  if (fresh) return;
  // 安全中心（IP 封禁 / 安全事件 / IP 信誉）整体下线，schema.sql 里已经不再建
  // 这三张表；老库升上来还留着，在这里清掉。ip_reputation 早就没代码碰了。
  await sql.unsafe(`drop table if exists ${table('ip_bans')}`);
  await sql.unsafe(`drop table if exists ${table('security_events')}`);
  await sql.unsafe(`drop table if exists ${table('ip_reputation')}`);
  // 段落点评（读者对文章某段落做批注）整体下线，schema.sql 里已不再建这张表；
  // 老库升上来还留着，在这里清掉。
  await sql.unsafe(`drop table if exists ${table('annotations')}`);
  // 联邦（federation）功能整体下线：跟随关系、联邦令牌、对端用户映射三张表
  // 一并删掉。表里没有在用的数据（跟随只服务联邦，联邦评论回调已经删干净），
  // 留着只会让每个查询都得记得避开它们。drop table if exists 是幂等的。
  await sql.unsafe(`drop table if exists ${table('followers')}`);
  await sql.unsafe(`drop table if exists ${table('federation_tokens')}`);
  await sql.unsafe(`drop table if exists ${table('federated_users')}`);
  // 上游 v3.0.0 把 Coding 页整站下线，并在这里清掉 coding_* 配置与菜单条目。
  // 本站保留 Coding 页（页脚菜单挂着 /coding，且已配好 GitHub 仓库），
  // 所以这段清理必须去掉 —— 否则每次启动都会把 coding_* 配置和菜单条目删掉。
  //
  // 2026-12-06 · 本次升级 · 保留 coding 页
  //
  // 若之后决定跟随上游下线，把下面这段恢复回去即可（连同 'page_coding'）。

  // 2026-08-17 死代码普查扫出来的 option 残留：代码里既没有写入方、也没有
  // 读取方，只是躺在表里。每一条都在 app/start/src 与 app/admin/src 全量
  // grep 过，确认 0 命中才列进来。
  await sql.unsafe(`delete from ${table('options')} where name in (
    -- 评论限流（cc = comment control）。限流后来改成走 comment_rate_limits
    -- 队列表，这三个阈值再没人读过。
    'cc_enabled', 'cc_limit_5s', 'cc_limit_60s',
    -- 按国家做访问限制。中间件随安全中心一并下线，配置留着没人看。
    'geo_enabled', 'geo_mode', 'geo_countries',
    -- 后台 Settings 表单里塞过这两个键，但页面上没有控件渲染它们、后端也不读。
    -- **注意真正的 2FA 是活的**，它存在 users.totp_enabled 列上，
    -- 走 services/auth-security.ts，跟这两个同名 option 无关。
    'two_factor_enabled', 'two_factor_code',
    -- 早已迁到 SEO 标签页的 seo_default_keywords，旧键空着没人用。
    'site_keywords',
    -- 联邦回调的共享密钥。联邦功能整体下线，后台表单与后端读取方都已删除。
    'federation_webhook_secret'
  )`);
}

export async function initDb() {
  if (!(await dbReady())) return false;
  return sql.begin(async (tx) => {
    const [{ version }] = await tx<{ version: number }[]>`select current_setting('server_version_num')::int as version`;
    if (Math.floor(version / 10_000) !== POSTGRES_MAJOR) {
      throw new Error(`Utterlog requires PostgreSQL ${POSTGRES_MAJOR}. Migrate the database before starting this version.`);
    }
    await tx`select pg_advisory_xact_lock(hashtext('utterlog:bootstrap'))`;
    const fresh = await bootstrapSchemaIfFresh(tx);
    await runCoreMigrations(tx, fresh);
    return true;
  });
}
