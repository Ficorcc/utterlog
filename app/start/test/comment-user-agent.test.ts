import { beforeAll, describe, expect, mock, test } from 'bun:test';

/**
 * 评论载荷里不再下发 UA 全串。
 *
 * 线上实测：首页一次就带出 10 条评论者的完整 User-Agent
 * （形如「Mozilla/5.0 (iPhone; CPU iPhone OS 17_7_1 …)」），而
 * os_name / browser_name 一个都没有 —— 前台是在拿原始 UA 串自己解析。
 *
 * 代价有两头：1.5 KB 左右的冗余载荷，以及把评论者的操作系统与浏览器版本
 * 公开给每个访客。现在服务端解析好短名再下发。
 */

const UA_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_7_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.7 Mobile/15E148 Safari/604.1';
const UA_WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const COMMENT_ROW = {
  id: 7,
  post_id: 31,
  parent_id: 0,
  author_name: '织梦岁月',
  author_email: 'friend@example.com',
  author_url: 'https://friend.example.com',
  author_ip: '203.0.113.9',
  author_agent: UA_IPHONE,
  client_hints: '{"platform":"iOS"}',
  visitor_id: 'v-abcdef',
  content: '写得好',
  status: 'approved',
  created_at: 1_700_000_000,
  geo: null,
  user_role: '',
};

/** 当前这条评论的 UA —— 换一条就换浏览器。 */
let currentUa = UA_IPHONE;

mock.module('../src/backend/db/helpers', () => ({
  one: async (query: string) => {
    if (query.includes('count(*)')) return { count: '1' };
    return null;
  },
  many: async (query: string) => {
    if (query.includes('comments')) return [{ ...COMMENT_ROW, author_agent: currentUa }];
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

describe('评论列表的 UA 字段', () => {
  test('不下发 UA 全串', async () => {
    const result = await publicRead.listComments({ postId: 31 });
    const row = result.data[0] as Record<string, unknown>;
    expect(row.user_agent).toBeUndefined();
    expect(row.author_agent).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('Mozilla/5.0');
    expect(JSON.stringify(result)).not.toContain('iPhone OS 17_7_1');
  });

  test('下发的是「系统 · 浏览器」短名', async () => {
    const result = await publicRead.listComments({ postId: 31 });
    const row = result.data[0] as Record<string, unknown>;
    expect(row.os_name).toBe('iOS');
    expect(row.browser_name).toBe('Safari');
  });

  test('文章页那条独立的评论查询同样不下发 UA 全串', async () => {
    const rows = await publicRead.listPostComments(31);
    const row = rows[0] as Record<string, unknown>;
    expect(row.user_agent).toBeUndefined();
    expect(row.author_agent).toBeUndefined();
    expect(row.os_name).toBe('iOS');
    expect(row.browser_name).toBe('Safari');
  });

  test('桌面端浏览器解析成短名', async () => {
    currentUa = UA_WINDOWS;
    const result = await publicRead.listComments({ postId: 31 });
    const row = result.data[0] as Record<string, unknown>;
    expect(['Windows 10', 'Windows 11']).toContain(row.os_name);
    expect(row.browser_name).toBe('Chrome');
    expect(String(row.author_agent || '')).not.toContain(UA_WINDOWS);
  });
});
