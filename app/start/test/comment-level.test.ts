import { beforeAll, describe, expect, mock, test } from 'bun:test';

/**
 * 评论者等级与地理位置。
 *
 * 起因：前台每个人都显示 Lv.1、累计 1 条评论 —— 因为 listComments 里
 * `comment_count: 1` 和 `level: 1` 是**写死的常量**，从来没算过。
 * 线上实际有人评论 171 条、25 条、19 条，全都顶着 Lv.1。
 *
 * 这里断言的是接口**返回什么**：等级按累计评论数换算，累计数来自数据库里
 * 「已通过」的评论，地理位置按格式还原，博主的属地对匿名访客隐藏。
 */

/** 每个作者的已通过评论数。 */
const countsByEmail = new Map<string, number>();

/** 当前这一批评论行。 */
let commentRows: Array<Record<string, unknown>> = [];

/** 记录取数时真正发出的查询，用来确认没有 N+1。 */
const queries: string[] = [];

mock.module('../src/backend/db/helpers', () => ({
  one: async (sql: string) => {
    queries.push(sql.replace(/\s+/g, ' ').trim());
    if (sql.includes('count(*)')) return { count: String(commentRows.length) };
    return null;
  },
  many: async (sql: string, params: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    queries.push(normalized);
    // 邮箱维度的累计评论数
    if (normalized.includes('as email, count(*)')) {
      const emails = (params[0] as string[]) || [];
      return emails.map((email) => ({ email, n: String(countsByEmail.get(email) ?? 0) }));
    }
    // user_id 维度的累计评论数
    if (normalized.includes('as uid, count(*)')) return [];
    // 评论行本身
    if (normalized.includes('from ul_comments c')) return commentRows;
    return [];
  },
  exec: async () => ({ count: 1 }),
  nowUnix: () => 1_700_000_000,
  intParam: (value: string | undefined, fallback = 0) => Number(value ?? fallback) || fallback,
  pageParams: () => ({ page: 1, perPage: 20 }),
}));

type PublicRead = typeof import('../src/backend/public-read');
let publicRead: PublicRead;

beforeAll(async () => {
  publicRead = await import('../src/backend/public-read');
});

function commentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    post_id: 31,
    parent_id: 0,
    author_name: '访客',
    author_email: 'guest@example.com',
    author_url: '',
    author_ip: '203.0.113.9',
    author_agent: 'Mozilla/5.0',
    user_id: 0,
    visitor_id: '',
    content: '写得好',
    status: 'approved',
    created_at: 1_700_000_000,
    geo: null,
    user_role: '',
    ...overrides,
  };
}

describe('等级换算', () => {
  test('等级按累计评论数换算', async () => {
    // 取自线上 ul_comments 的实际聚合结果
    const cases: Array<[number, number]> = [
      [171, 9],   // 西风
      [25, 5],    // 威言威语
      [19, 4],    // ymz316 / obaby
      [9, 3],     // 蒙需
      [1, 1],     // 新访客
      [0, 1],     // 没有评论
      [250, 10],
      [9999, 10], // 超过最高门槛仍是 Lv.10
    ];
    for (const [count, level] of cases) {
      countsByEmail.set('guest@example.com', count);
      commentRows = [commentRow()];
      const result = await publicRead.listComments({ postId: 31 });
      const row = result.data[0] as Record<string, unknown>;
      expect(row.comment_count).toBe(count);
      expect(row.level).toBe(level);
    }
  });

  test('累计数不是每行一次查询 —— 一批评论只发固定的几条统计查询', async () => {
    countsByEmail.clear();
    commentRows = Array.from({ length: 6 }, (_, index) =>
      commentRow({ id: index + 1, author_email: `guest${index}@example.com` }),
    );
    queries.length = 0;
    await publicRead.listComments({ postId: 31 });
    const countQueries = queries.filter((sql) => sql.includes('count(*)::text as n'));
    // 邮箱一条、user_id 一条 —— 与行数无关
    expect(countQueries.length).toBeLessThanOrEqual(2);
  });
});

describe('geo 字段的还原', () => {
  test('正常的一层 JSON', async () => {
    commentRows = [commentRow({ geo: JSON.stringify({ country_code: 'cn', city: '杭州' }) })];
    const result = await publicRead.listComments({ postId: 31 });
    expect((result.data[0] as Record<string, unknown>).geo).toEqual({ country_code: 'cn', city: '杭州' });
  });

  test('双重序列化的也能还原 —— 这是线上实际存在的格式', async () => {
    // 库里存的是 "{\"country_code\":\"uz\"}" —— parse 一次只剥掉外层引号，
    // 结果还是字符串，前台 geo?.country_code 取不到值，国旗和城市整块不渲染。
    const doubled = JSON.stringify(JSON.stringify({ country_code: 'uz', city: 'Tashkent' }));
    commentRows = [commentRow({ geo: doubled })];
    const result = await publicRead.listComments({ postId: 31 });
    expect((result.data[0] as Record<string, unknown>).geo).toEqual({ country_code: 'uz', city: 'Tashkent' });
  });

  test('已经是对象就原样返回', async () => {
    const geo = { country_code: 'jp' };
    commentRows = [commentRow({ geo })];
    const result = await publicRead.listComments({ postId: 31 });
    expect((result.data[0] as Record<string, unknown>).geo).toBe(geo);
  });

  test('空值与坏数据返回 null，不抛错', async () => {
    for (const bad of [null, undefined, '', '不是JSON', '{坏', 0]) {
      commentRows = [commentRow({ geo: bad })];
      const result = await publicRead.listComments({ postId: 31 });
      expect((result.data[0] as Record<string, unknown>).geo).toBeNull();
    }
  });

  test('解析出非对象（数字/字符串字面量）也返回 null', async () => {
    for (const bad of ['123', '"just a string"']) {
      commentRows = [commentRow({ geo: bad })];
      const result = await publicRead.listComments({ postId: 31 });
      expect((result.data[0] as Record<string, unknown>).geo).toBeNull();
    }
  });
});

describe('博主的地理位置不对外露', () => {
  // 访客的归属地是社区氛围的一部分，但博主每条评论都标出常驻城市
  // 等于公开自己的行踪（线上曾每条都显示 uz Tashkent）。
  // 在后端抹掉而不是只在前台隐藏 —— 否则 API 照样查得到。
  const geo = { country_code: 'uz', city: 'Tashkent' };

  test('匿名访客看不到博主的 geo，管理员看得到', async () => {
    commentRows = [commentRow({ user_role: 'admin', geo })];

    const anon = await publicRead.listComments({ postId: 31 });
    expect((anon.data[0] as Record<string, unknown>).geo).toBeNull();

    const admin = await publicRead.listComments({ postId: 31, authed: true });
    expect((admin.data[0] as Record<string, unknown>).geo).toEqual(geo);
  });

  test('普通访客的 geo 照旧给得出去', async () => {
    commentRows = [commentRow({ user_role: '', geo })];
    const anon = await publicRead.listComments({ postId: 31 });
    expect((anon.data[0] as Record<string, unknown>).geo).toEqual(geo);
  });

  test('listPostComments 这条路径同样隐藏 —— 不能换个接口就露出来', async () => {
    commentRows = [commentRow({ user_role: 'admin', geo })];
    const rows = await publicRead.listPostComments(31);
    expect((rows[0] as Record<string, unknown>).geo).toBeNull();

    commentRows = [commentRow({ user_role: '', geo })];
    const others = await publicRead.listPostComments(31);
    expect((others[0] as Record<string, unknown>).geo).toEqual(geo);
  });
});
