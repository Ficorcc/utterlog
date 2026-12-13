import { beforeAll, describe, expect, mock, test } from 'bun:test';

/**
 * 站点同步来源标识（source_site_uuid / source_type / source_id）的脱敏。
 *
 * 这三列说明「这一条数据是从哪个站点同步来的」。它们对访客没有任何价值，
 * 却把本站的站点标识与同步拓扑挂在了公网上 —— 审计实测公开文章接口
 * 39 篇带 site uuid、评论接口 487/500 条带。
 *
 * 口径与评论侧一直以来的做法一致：匿名访客看不到，管理员看得见
 * （后台排查同步来源要用）。
 */

const POST_ROW = {
  id: 1,
  title: '文章',
  slug: 'post',
  status: 'publish',
  type: 'post',
  created_at: 1_700_000_000,
  source_site_uuid: 'site-uuid-1',
  source_type: 'sync',
  source_id: 'remote-7',
  content: '正文',
};

const META_ROW = {
  id: 3,
  name: '随笔',
  slug: 'essay',
  type: 'category',
  count: 2,
  source_site_uuid: 'site-uuid-1',
  source_type: 'sync',
  source_id: 'remote-7',
};

const LINK_ROW = {
  id: 5,
  name: '友链',
  url: 'https://example.com',
  email: 'owner@example.com',
  logo: '',
  icon_url: '',
  source_site_uuid: 'site-uuid-1',
  source_type: 'sync',
  source_id: 'remote-7',
};

const MEDIA_ROW = {
  id: 9,
  album_id: 2,
  category: 'image',
  url: '/uploads/a.png',
  source_site_uuid: 'site-uuid-1',
  source_type: 'sync',
  source_id: 'remote-7',
};

/** 当前扮演的登录角色。 */
let currentRole: string | null = null;

mock.module('../src/backend/db/helpers', () => ({
  one: async (query: string) => {
    if (query.includes('users') && query.includes('token_version')) {
      return { role: currentRole || 'user', status: 'active', token_version: 1 };
    }
    if (query.includes('count(*)')) return { count: '1' };
    if (query.includes('from ul_posts') || query.includes('from ul_metas') || query.includes('from ul_links')) {
      return POST_ROW;
    }
    return null;
  },
  many: async (query: string) => {
    if (query.includes('from ul_metas')) return [META_ROW];
    if (query.includes('from ul_links')) return [LINK_ROW];
    if (query.includes('from ul_media')) return [MEDIA_ROW];
    if (query.includes('from ul_relationships')) return [];
    return [];
  },
  exec: async () => ({ count: 0 }),
  nowUnix: () => 1_700_000_000,
}));

let metas: typeof import('../src/backend/services/metas');
let contentRecords: typeof import('../src/backend/services/content-records');

beforeAll(async () => {
  metas = await import('../src/backend/services/metas');
  contentRecords = await import('../src/backend/services/content-records');
});

describe('分类标签的同步来源标识', () => {
  test('匿名访客拿不到那三列', async () => {
    const result = await metas.listMetaRecords('category', { includeEmpty: true });
    const row = result.rows[0] as Record<string, unknown>;
    expect(row.source_site_uuid).toBeUndefined();
    expect(row.source_type).toBeUndefined();
    expect(row.source_id).toBeUndefined();
    // 正文字段照旧在
    expect(row.name).toBe('随笔');
  });

  test('管理员仍然看得见（后台排查同步来源要用）', async () => {
    const result = await metas.listMetaRecords('category', { includeEmpty: true, authed: true });
    const row = result.rows[0] as Record<string, unknown>;
    expect(row.source_site_uuid).toBe('site-uuid-1');
  });

  test('单条查询也是同一套口径', async () => {
    const anon = await metas.getMetaRecord('category', 3);
    expect((anon as Record<string, unknown>).source_site_uuid).toBeUndefined();
    const admin = await metas.getMetaRecord('category', 3, true);
    expect((admin as Record<string, unknown>).source_site_uuid).toBe('site-uuid-1');
  });
});

describe('友链的同步来源标识', () => {
  test('匿名访客拿不到那三列，邮箱照旧换成头像 URL', async () => {
    const rows = await contentRecords.listContentRecords('links', {});
    const row = rows.rows[0] as Record<string, unknown>;
    expect(row.source_site_uuid).toBeUndefined();
    expect(row.source_type).toBeUndefined();
    expect(row.source_id).toBeUndefined();
    expect(row.email).toBeUndefined();
    expect(row.avatar).toBeTruthy();
  });

  test('管理员看得见那三列', async () => {
    const rows = await contentRecords.listContentRecords('links', { authed: true });
    const row = rows.rows[0] as Record<string, unknown>;
    expect(row.source_site_uuid).toBe('site-uuid-1');
  });
});

describe('路由接线', () => {
  test('四个分类标签接口都按登录角色决定要不要保留同步来源', async () => {
    const { readFileSync } = await import('node:fs');
    const files = [
      '../src/routes/api/v1/categories.ts',
      '../src/routes/api/v1/tags.ts',
      '../src/routes/api/v1/categories/$id.ts',
      '../src/routes/api/v1/tags/$id.ts',
    ];
    for (const file of files) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(source).toContain('authenticateRequest');
      expect(source).toContain("session?.role === 'admin'");
    }
  });
});
