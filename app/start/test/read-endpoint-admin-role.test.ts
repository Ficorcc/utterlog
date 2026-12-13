import { beforeAll, describe, expect, mock, test } from 'bun:test';

/**
 * 「登录过」不等于「管理员」。
 *
 * 原来的读接口把 `authed` 当成管理员用，而各路由传的是 `Boolean(session)`
 * —— 只看有没有令牌，不看角色。只要库里多出一个普通账号，草稿、待审评论、
 * 评论者的邮箱与 IP 就对所有登录用户全线失守。
 *
 * 这里的断言落在接口响应上：普通账号与匿名访客看到的东西必须一样，
 * 管理员才能看到敏感字段。
 */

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
};

const PUBLISHED_POST = { id: 1, title: '已发布', slug: 'published', status: 'publish', type: 'post', created_at: 1_700_000_000 };
const DRAFT_POST = { id: 2, title: '草稿', slug: 'draft', status: 'draft', type: 'post', created_at: 1_700_000_000 };
const PUBLIC_MOMENT = { id: 1, content: '公开说说', visibility: 'public', created_at: 1_700_000_000 };
const PRIVATE_MOMENT = { id: 2, content: '私密说说', visibility: 'private', created_at: 1_700_000_000 };
const PUBLISHED_BOOK = { id: 1, title: '已出版', status: 'publish' };
const DRAFT_BOOK = { id: 2, title: '草稿书', status: 'draft' };

/** 当前测试里扮演登录用户的角色。 */
let currentRole = 'user';

mock.module('../src/backend/db/helpers', () => ({
  one: async (query: string) => {
    if (query.includes('users') && query.includes('token_version')) {
      return { role: currentRole, status: 'active', token_version: 1 };
    }
    if (query.includes('information_schema')) return { column_name: 'status' };
    if (query.includes('count(*)')) return { count: '1' };
    return null;
  },
  many: async (query: string, params: unknown[] = []) => {
    if (query.includes('information_schema')) {
      return [{ column_name: 'id' }, { column_name: 'title' }, { column_name: 'status' }];
    }
    const flat = params.map((p) => String(p ?? ''));
    if (query.includes('from ul_comments')) {
      // 带了搜索词（ilike 的 % 通配）就搜不到 —— 模拟库里没有匹配的评论
      if (flat.some((p) => p.includes('%'))) return [];
      if (flat.includes('pending')) return [{ ...COMMENT_ROW, status: 'pending' }];
      if (flat.includes('approved')) return [COMMENT_ROW];
      return [];
    }
    if (query.includes('from ul_posts')) {
      if (flat.includes('draft')) return [DRAFT_POST];
      if (flat.includes('publish')) return [PUBLISHED_POST];
      return [PUBLISHED_POST, DRAFT_POST];
    }
    if (query.includes('from ul_moments')) {
      if (flat.includes('private')) return [PRIVATE_MOMENT];
      return [PUBLIC_MOMENT];
    }
    if (query.includes('from ul_books')) {
      if (flat.includes('draft')) return [DRAFT_BOOK];
      return [PUBLISHED_BOOK];
    }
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

mock.module('../src/backend/auth/jwt', () => ({
  verifyAccessToken: async () => ({ userId: 7, tokenVersion: 1, payload: { type: 'access' } }),
  verifyRefreshToken: async () => ({ userId: 7, tokenVersion: 1, payload: { type: 'refresh' } }),
  verifyToken: async () => ({ userId: 7, tokenVersion: 1, payload: { type: 'access' } }),
  signAccessToken: async () => ({ token: 'x', expiresAt: 0 }),
  signRefreshToken: async () => ({ token: 'x' }),
}));

let commentsRoute: typeof import('../src/routes/api/v1/comments/index');
let postsRoute: typeof import('../src/routes/api/v1/posts');
let momentsRoute: typeof import('../src/routes/api/v1/moments/index');
let resourceRoute: typeof import('../src/routes/api/v1/$resource');

beforeAll(async () => {
  commentsRoute = await import('../src/routes/api/v1/comments/index');
  postsRoute = await import('../src/routes/api/v1/posts');
  momentsRoute = await import('../src/routes/api/v1/moments/index');
  resourceRoute = await import('../src/routes/api/v1/$resource');
});

function authHeaders() {
  return { authorization: 'Bearer test-token' };
}

async function callComments(query = '') {
  const handler = commentsRoute.Route.options.server.handlers.GET as (args: any) => Promise<Response>;
  const res = await handler({
    request: new Request(`http://localhost/api/v1/comments${query}`, { headers: authHeaders() }),
  });
  return res.json() as Promise<{ data: any[] }>;
}

async function callPosts(query = '') {
  const handler = postsRoute.Route.options.server.handlers.GET as (args: any) => Promise<Response>;
  const res = await handler({
    request: new Request(`http://localhost/api/v1/posts${query}`, { headers: authHeaders() }),
  });
  return res.json() as Promise<{ data: any[] }>;
}

async function callMoments(query = '') {
  const handler = momentsRoute.Route.options.server.handlers.GET as (args: any) => Promise<Response>;
  const res = await handler({
    request: new Request(`http://localhost/api/v1/moments${query}`, { headers: authHeaders() }),
  });
  return res.json() as Promise<{ data: any[] }>;
}

async function callResource(resource: string, query = '') {
  const handler = resourceRoute.Route.options.server.handlers.GET as (args: any) => Promise<Response>;
  const res = await handler({
    request: new Request(`http://localhost/api/v1/${resource}${query}`, { headers: authHeaders() }),
    params: { resource },
  });
  return res.json() as Promise<{ data: any[] }>;
}

describe('普通账号看到的东西必须和匿名访客一样', () => {
  test('评论列表里没有评论者的邮箱与 IP', async () => {
    currentRole = 'user';
    const body = await callComments();
    const row = body.data[0];
    expect(row.author_email).toBe('');
    expect(row.email).toBe('');
    expect(row.author_ip).toBe('');
    expect(row.ip).toBe('');
  });

  test('普通账号放开 status 参数也没用 —— 待审评论看不到', async () => {
    currentRole = 'user';
    const body = await callComments('?status=pending');
    for (const row of body.data) expect(row.status).toBe('approved');
  });

  test('普通账号放开 search 参数也没用 —— 搜索词被丢掉', async () => {
    currentRole = 'user';
    // 搜索词被丢掉 = 查询里没有 ilike 条件 = 照常返回全部已过审评论
    const body = await callComments('?search=nobody@example.com');
    expect(body.data.length).toBe(1);
    expect(body.data[0].status).toBe('approved');
  });

  test('草稿文章看不到', async () => {
    currentRole = 'user';
    const body = await callPosts('?status=draft');
    for (const row of body.data) expect(row.status).toBe('publish');
  });

  test('其它内容类型的草稿看不到', async () => {
    currentRole = 'user';
    const body = await callResource('books', '?status=draft');
    for (const row of body.data) expect(row.status).toBe('publish');
  });

  test('非公开的说说看不到', async () => {
    currentRole = 'user';
    const body = await callMoments('?visibility=private');
    for (const row of body.data) expect(row.visibility).toBe('public');
  });
});

describe('管理员仍然拿得到敏感字段', () => {
  test('评论列表里有邮箱与 IP', async () => {
    currentRole = 'admin';
    const body = await callComments();
    const row = body.data[0];
    expect(row.author_email).toBe('friend@example.com');
    expect(row.author_ip).toBe('203.0.113.9');
  });

  test('管理员的搜索词是生效的', async () => {
    currentRole = 'admin';
    const body = await callComments('?search=nobody@example.com');
    expect(body.data.length).toBe(0);
  });

  test('能看到待审评论', async () => {
    currentRole = 'admin';
    const body = await callComments('?status=pending');
    expect(body.data.length).toBe(1);
    expect(body.data[0].status).toBe('pending');
  });

  test('能看到草稿文章', async () => {
    currentRole = 'admin';
    const body = await callPosts('?status=draft');
    expect(body.data.length).toBe(1);
    expect(body.data[0].title).toBe('草稿');
  });

  test('能看到其它内容类型的草稿', async () => {
    currentRole = 'admin';
    const body = await callResource('books', '?status=draft');
    expect(body.data.length).toBe(1);
    expect(body.data[0].title).toBe('草稿书');
  });

  test('能看到非公开的说说', async () => {
    currentRole = 'admin';
    const body = await callMoments('?visibility=private');
    expect(body.data.length).toBe(1);
    expect(body.data[0].visibility).toBe('private');
  });
});
