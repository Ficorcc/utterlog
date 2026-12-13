import { beforeAll, describe, expect, mock, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { emailIdentityHashSql } from '../src/backend/services/comment-rankings';
import { POST_SEARCH_COLUMNS, POST_SEARCH_SNIPPET_LENGTH } from '../src/backend/services/search';

/**
 * 两处对外边界的回归测试：
 *
 *   1. 评论排行榜的身份键（identity_key）必须是邮箱哈希而不是明文。
 *      控制面板是公开页，identity_key 会作为 entries[].key 下发给浏览器 ——
 *      明文邮箱等于把最近访客的邮箱清单挂在公网，curl 一次就能拖走。
 *   2. 搜索结果必须走字段白名单，评论列表必须抹掉同步来源那几列。
 *
 * 断言一律对着源码文本和导出的纯函数做，不依赖行号 —— 挪个行、换个写法，
 * 契约不变，用例也不该跟着碎。
 */

const readSource = (relative: string) =>
  readFileSync(new URL(relative, import.meta.url), 'utf8');

/** 取某个导出函数所在的源码片段（到下一个顶层 export 为止）。 */
function functionSource(source: string, name: string) {
  const start = source.indexOf(`export async function ${name}`);
  expect(start).toBeGreaterThan(-1);
  const rest = source.slice(start + 1);
  const next = rest.indexOf('\nexport ');
  return next === -1 ? rest : rest.slice(0, next);
}

/** 把表别名抹掉，只留下算法本身：两边要一致，比的应该是算法。 */
function normalizedHash(alias: string) {
  return emailIdentityHashSql(alias).replace(new RegExp(`\\b${alias}\\.`, 'g'), 'X.');
}

describe('评论排行榜的身份键', () => {
  const source = readSource('../src/backend/services/comment-rankings.ts');

  test('不再拼明文邮箱', () => {
    expect(source).not.toMatch(/'email:'\s*\|\|\s*lower\(/);
    expect(source).not.toMatch(/'email:'\s*\|\|\s*trim\(/);
    expect(source).not.toMatch(/'email:'\s*\|\|\s*coalesce\(/);
  });

  test('邮箱身份走 Postgres 侧的哈希', () => {
    // md5 是 PostgreSQL 自带函数，不需要额外扩展；哈希在数据库这一侧算，
    // 数据库就不会产出明文 key。
    expect(emailIdentityHashSql('c')).toBe("md5(lower(trim(coalesce(c.author_email, ''))))");
    expect(source).toContain('md5(lower(trim(coalesce(');
  });

  test('哈希前先归一化 —— 大小写和空格不同的同一个邮箱要算同一个人', () => {
    const sql = emailIdentityHashSql('c');
    expect(sql).toContain('lower(');
    expect(sql).toContain('trim(');
    // 顺序是 lower(trim(...))：先 trim 再 lower，口径与原来的明文键一致。
    expect(sql.indexOf('lower(')).toBeLessThan(sql.indexOf('trim('));
  });

  test('文章评论和说说评论用同一个哈希表达式', () => {
    const aliases = [...source.matchAll(/emailIdentityHashSql\('(\w+)'\)/g)].map((m) => m[1]);
    expect(aliases.length).toBeGreaterThanOrEqual(2);
    expect(aliases).toContain('c');
    expect(aliases).toContain('mc');
    // 两处只差表别名，算法与归一化口径必须完全一致，否则同一个人的两条
    // 评论在合并时对不上，排行榜会裂成两行。
    const normalized = aliases.map((alias) => normalizedHash(alias));
    expect(new Set(normalized).size).toBe(1);
  });

  test('评论列表的访客统计用同一个表达式', () => {
    const publicRead = readSource('../src/backend/public-read.ts');
    expect(publicRead).not.toMatch(/'email:'\s*\|\|\s*lower\(/);
    expect(publicRead).toContain('emailIdentityHashSql(alias)');
  });
});

describe('搜索结果的字段白名单', () => {
  const source = readSource('../src/backend/services/search.ts');
  const searchPosts = functionSource(source, 'searchPosts');

  test('白名单只有这九列', () => {
    expect(POST_SEARCH_COLUMNS.split(',').map((part) => part.trim())).toEqual([
      'id', 'title', 'slug', 'excerpt', 'cover_url', 'published_at', 'created_at', 'updated_at',
    ]);
  });

  test('不再 select * —— posts 表每一列都出去过（实测单次 282KB）', () => {
    expect(searchPosts).not.toContain('select *');
  });

  test('内部同步来源列不进结果', () => {
    expect(searchPosts).not.toContain('source_site_uuid');
    expect(searchPosts).not.toContain('source_type');
    expect(POST_SEARCH_COLUMNS).not.toContain('source_');
  });

  test('正文只给片段，不给整篇', () => {
    expect(POST_SEARCH_SNIPPET_LENGTH).toBe(300);
    expect(searchPosts).toContain('content_snippet');
    // 白名单里不能有正文列
    expect(POST_SEARCH_COLUMNS).not.toContain('content');
    expect(POST_SEARCH_COLUMNS).not.toContain('source_');
    // select 列表里也不能额外挂上裸的 content 列
    // （片段表达式里的 coalesce(content, '') 不算整列）。
    const selectLists = [...searchPosts.matchAll(/select\s+([\s\S]*?)\s+from\s/g)].map((m) => m[1]);
    expect(selectLists.length).toBeGreaterThanOrEqual(2);
    for (const list of selectLists) {
      expect(list).toContain('content_snippet');
      const cleaned = list.replace(/coalesce\(content, ''\)/g, '').replace(/content_snippet/g, '');
      expect(cleaned).not.toMatch(/(^|[\s,])content([\s,]|$)/);
    }
  });
});

const COMMENT_ROW = {
  id: 7,
  post_id: 31,
  parent_id: 0,
  author_name: '织梦岁月',
  author_email: 'friend@example.com',
  author_url: 'https://friend.example.com',
  author_ip: '203.0.113.9',
  author_agent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  client_hints: '{"platform":"macOS"}',
  visitor_id: 'v-abcdef',
  content: '写得好',
  status: 'approved',
  created_at: 1_700_000_000,
  geo: null,
  user_role: '',
  source_site_uuid: 'acc0bee8-34ee-4f70-b523-3b944a9fde33',
  source_type: 'wordpress',
  source_id: 'wp-post-128',
};

mock.module('../src/backend/db/helpers', () => ({
  one: async (query: string) => {
    if (query.includes('count(*)')) return { count: '1' };
    return null;
  },
  many: async (query: string) => {
    if (query.includes('comments')) return [COMMENT_ROW];
    return [];
  },
  exec: async () => ({ count: 1 }),
  nowUnix: () => 1_700_000_000,
  intParam: (value: string | undefined, fallback = 0) => Number(value ?? fallback) || fallback,
  pageParams: () => ({ page: 1, perPage: 20 }),
}));

mock.module('../src/backend/db/options', () => ({
  optionValue: async (_name: string, fallback = '') => fallback,
  saveOption: async () => {},
  readOptionMap: async () => ({}),
  invalidateOptionCache: () => {},
}));

let publicRead: typeof import('../src/backend/public-read');

beforeAll(async () => {
  publicRead = await import('../src/backend/public-read');
});

describe('评论接口的同步来源字段', () => {
  test('匿名访客拿不到 source_site_uuid / source_type / source_id', async () => {
    const result = await publicRead.listComments({ postId: 31 });
    const row = result.data[0] as Record<string, unknown>;
    for (const field of ['source_site_uuid', 'source_type', 'source_id']) {
      expect(row[field] === undefined || row[field] === '' || row[field] === null).toBe(true);
    }
    // 整条响应序列化后不该出现源站标识
    expect(JSON.stringify(result)).not.toContain('acc0bee8-34ee-4f70-b523-3b944a9fde33');
    expect(JSON.stringify(result)).not.toContain('wp-post-128');
  });

  test('管理员视图原样保留 —— 后台要看数据是从哪同步来的', async () => {
    const result = await publicRead.listComments({ postId: 31, authed: true });
    const row = result.data[0] as Record<string, unknown>;
    expect(row.source_site_uuid).toBe('acc0bee8-34ee-4f70-b523-3b944a9fde33');
    expect(row.source_type).toBe('wordpress');
    expect(row.source_id).toBe('wp-post-128');
  });

  test('原有的邮箱与 IP 脱敏没被破坏', async () => {
    const result = await publicRead.listComments({ postId: 31 });
    const row = result.data[0] as Record<string, unknown>;
    for (const field of ['author_email', 'email', 'author_ip', 'ip', 'client_hints', 'visitor_id']) {
      expect(row[field] === undefined || row[field] === '' || row[field] === null).toBe(true);
    }
  });

  test('文章页那条独立的评论查询也抹掉同步来源', async () => {
    const rows = await publicRead.listPostComments(31);
    for (const field of ['source_site_uuid', 'source_type', 'source_id']) {
      expect((rows[0] as Record<string, unknown>)[field] === undefined
        || (rows[0] as Record<string, unknown>)[field] === '').toBe(true);
    }
  });
});
