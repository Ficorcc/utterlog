import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test';

/**
 * AI 评论审核。这块此前零测试覆盖，而它决定「访客的评论是发出去还是进垃圾箱」。
 *
 * 两个方向都出过问题，所以两边都要锁：
 *   - **静默放行**：审核排在「全局审核开关」之后，而那个开关默认 false 会先把
 *     状态改成 approved，于是审核那行的 `status === 'pending'` 永远不成立 ——
 *     站长开了 AI 审核、配好 provider、测试通过，线上一条都没审。
 *   - **误杀**：`parsed.passed === true` 严格判断 + confidence 缺省取 0 + 默认
 *     阈值 0.8，导致 `{"passed":true}`（不给 confidence）这种最常见的模型输出
 *     被判成不通过，默认动作直接标 spam，而访客收到的是「已提交，审核通过后显示」。
 *
 * 判不出来的时候宁可漏过也不误杀 —— 垃圾评论还能人工删，误杀的正常评论
 * 用户不会再来第二次。
 */

const NOW = 1_800_000_000;

let options: Record<string, string> = {};
let aiRawResponse = '';
let aiShouldThrow: Error | null = null;
let insertedStatus = '';
/** 模型被调用的次数 —— 用它确认「审核到底跑没跑」。 */
let aiCalls = 0;
/** 最近一次发给模型的请求体 —— 用来确认空提示词确实回退了默认模板。 */
let lastRequestBody = '';
/** id.utterlog.com 通行证校验请求次数。 */
let passportCalls = 0;
/** 该邮箱历史已通过评论数（模拟「老访客邮箱信任」）。 */
let approvedEmailCount = '0';
/** 近 90 天已有评论正文（模拟模板洗稿查重）。 */
let recentCommentContents: string[] = [];
/** id.utterlog.com 通行证校验响应（null 表示校验不通过）。 */
let passportResponse: Record<string, unknown> | null = null;

mock.module('../src/backend/db/options', () => ({
  optionValue: async (name: string, fallback = '') => options[name] ?? fallback,
  saveOption: async () => {},
  invalidateOptionCache: () => {},
  readOptionMap: async () => ({}),
}));

mock.module('../src/backend/db/helpers', () => ({
  one: async (sql: string) => {
    if (sql.includes('ai_providers')) {
      return aiShouldThrow ? null : { id: 1, endpoint: 'https://api.example.com/v1/chat', model: 'gpt', api_key: 'k', timeout: 30 };
    }
    if (sql.includes('from') && sql.includes('posts')) return { id: 31, title: 'T', slug: 's', allow_comment: true };
    if (sql.includes('select role from')) return { role: 'admin' };
    if (sql.includes('count(*)')) {
      // 邮箱历史 approved 计数（唯一一条同时含 lower(author_email) 且不含 author_ip 的 count 查询）
      if (sql.includes('lower(author_email)') && !sql.includes('author_ip')) return { count: approvedEmailCount };
      return { count: '0' };
    }
    return null;
  },
  many: async (sql: string, params: unknown[] = []) => {
    if (sql.includes('insert into') && sql.includes('comments')) {
      insertedStatus = String(params[6] ?? '');
      return [{ id: 900 }];
    }
    if (sql.includes('select content from')) return recentCommentContents.map((content) => ({ content }));
    return [];
  },
  exec: async () => ({ count: 1 }),
  nowUnix: () => NOW,
  intParam: (v: string | undefined, f = 0) => Number(v ?? f) || f,
  pageParams: () => ({ page: 1, perPage: 20 }),
}));

// 周边副作用都桩掉：这里只关心「评论最后以什么状态落库」
mock.module('../src/backend/services/comment-captcha', () => ({
  verifyCommentCaptcha: async () => true,
  commentCaptchaMode: async () => 'off',
  // ── 下面这些是「被 mock 的模块」的真实导出里本 mock 漏掉的：
  // 少一个导出，被测代码链路上任何模块 import 它就是整文件 SyntaxError。
  commentCaptchaDifficulty: 'easy',
  commentCaptchaSvgDataUrl: () => 'data:image/svg+xml;base64,',
  createCommentCaptchaChallenge: async () => ({ id: 1, token: 'x' }),
  createCommentImageCaptcha: async () => ({ id: 1, token: 'x' }),
  randomCommentCaptchaCode: () => '123456',
}));
mock.module('../src/backend/services/notifications', () => ({
  createNotification: async () => {},
  // ── 下面这些是「被 mock 的模块」的真实导出里本 mock 漏掉的：
  // 少一个导出，被测代码链路上任何模块 import 它就是整文件 SyntaxError。
  NotificationServiceError: class NotificationServiceError extends Error {},
  deleteNotification: async () => {},
  listNotifications: async () => [],
  markAllNotificationsRead: async () => {},
  markNotificationRead: async () => {},
  notificationEventStream: () => null,
  notificationStreamUser: () => null,
  notificationTokenStillValid: async () => true,
  unreadNotificationCount: async () => 0,
}));
mock.module('../src/backend/telegram', () => ({
  sendCommentModerationTelegram: async () => {},
  // ── 下面这些是「被 mock 的模块」的真实导出里本 mock 漏掉的：
  // 少一个导出，被测代码链路上任何模块 import 它就是整文件 SyntaxError。
  sendDailyReportTelegram: async () => {},
  sendPostPublishedTelegram: async () => {},
  startTelegramDailyReport: async () => {},
}));
mock.module('../src/backend/wechat', () => ({
  sendCommentModerationWechat: async () => {},
  // ── 下面这些是「被 mock 的模块」的真实导出里本 mock 漏掉的：
  // 少一个导出，被测代码链路上任何模块 import 它就是整文件 SyntaxError。
  buildDailyReport: () => '',
  optionEnabled: async () => false,
  sendDailyReportWechat: async () => {},
  sendPostPublishedWechat: async () => {},
  sendWechatImage: async () => {},
  sendWechatText: async () => {},
  sendWechatToOwner: async () => {},
  splitWechatText: (text: string) => [text],
  startWechatDailyReport: async () => {},
  wechatGatewayConfig: () => null,
  wechatGatewayHealth: async () => null,
  wechatGatewayRequest: async () => null,
}));
mock.module('../src/backend/email', () => ({
  sendConfiguredEmail: async () => {},
}));
mock.module('../src/backend/geoip', () => ({
  lookupGeoIpCached: async () => null,
  lookupGeoIp: async () => null,
  lookupCurrentGeoIp: async () => null,
  normalizeGeoProvider: () => 'ipx' as const,
  publicIpForGeo: () => '',
  resetGeoIpCache: () => {},
}));

// 只桩掉网络，审核判定逻辑本身要真跑
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
  if (String(_url || '').includes('id.utterlog.com/api/v1/passport/verify')) {
    passportCalls += 1;
    return new Response(JSON.stringify(passportResponse || { success: false }), { status: 200 });
  }
  aiCalls += 1;
  lastRequestBody = String(init?.body || '');
  if (aiShouldThrow) throw aiShouldThrow;
  return new Response(JSON.stringify({ choices: [{ message: { content: aiRawResponse } }] }), { status: 200 });
}) as typeof fetch;

const { auditCommentContent } = await import('../src/backend/ai/comments');
const { createPublicComment } = await import('../src/backend/services/public-comments');

beforeEach(() => {
  options = { ai_comment_audit_enabled: 'true' };
  aiRawResponse = '';
  aiShouldThrow = null;
  insertedStatus = '';
  aiCalls = 0;
  lastRequestBody = '';
  passportCalls = 0;
  approvedEmailCount = '0';
  recentCommentContents = [];
  passportResponse = null;
});

describe('模型输出的容错', () => {
  test('标准输出：通过', async () => {
    aiRawResponse = '{"passed": true, "confidence": 0.95, "reason": "正常讨论"}';
    const r = await auditCommentContent('这篇写得不错');
    expect(r?.passed).toBe(true);
  });

  test('标准输出：不通过', async () => {
    aiRawResponse = '{"passed": false, "confidence": 0.95, "reason": "赌博广告"}';
    const r = await auditCommentContent('澳门线上赌场');
    expect(r?.passed).toBe(false);
  });

  test('不给 confidence 不能当成 0 —— 这是最常见的模型输出，原来会被判不通过', async () => {
    aiRawResponse = '{"passed": true}';
    const r = await auditCommentContent('正常评论');
    expect(r?.passed).toBe(true);
  });

  test('passed 是字符串也认', async () => {
    for (const raw of ['{"passed":"true","confidence":0.95}', '{"passed":"yes","confidence":0.9}']) {
      aiRawResponse = raw;
      expect((await auditCommentContent('x'))?.passed).toBe(true);
    }
  });

  test('字段名写成 pass / ok 也认', async () => {
    for (const raw of ['{"pass":true,"confidence":0.95}', '{"ok":true,"confidence":0.9}']) {
      aiRawResponse = raw;
      expect((await auditCommentContent('x'))?.passed).toBe(true);
    }
  });

  test('模型裹了 Markdown 代码块也能解出来', async () => {
    aiRawResponse = '```json\n{"passed": true, "confidence": 0.9}\n```';
    expect((await auditCommentContent('x'))?.passed).toBe(true);
  });

  test('完全解析不出来时返回 null（当作没审），不是判不通过', async () => {
    for (const raw of ['我觉得这条评论没问题', 'null', '{"foo":"bar"}', '{坏 JSON']) {
      aiRawResponse = raw;
      expect(await auditCommentContent('正常评论')).toBeNull();
    }
  });

  test('模型返回空内容按失败抛出，不能记成 success', async () => {
    // 空返回原来照样记 success 并原样返回，接上「空回复也能发布」
    // 就会往评论区插一条正文只有徽章的评论
    aiRawResponse = '';
    await expect(auditCommentContent('正常评论')).rejects.toThrow('空内容');
  });
});

describe('置信度阈值双向生效', () => {
  test('低置信度的「不通过」也不算数 —— 原来只推翻低置信度的「通过」', async () => {
    options.ai_comment_audit_threshold = '0.8';
    aiRawResponse = '{"passed": false, "confidence": 0.05, "reason": "拿不准"}';
    // 0.05 的把握就把人家评论杀了，不合理；返回 null 交回上层当没审
    expect(await auditCommentContent('正常评论')).toBeNull();
  });

  test('低置信度的「通过」同样不算数', async () => {
    options.ai_comment_audit_threshold = '0.8';
    aiRawResponse = '{"passed": true, "confidence": 0.1}';
    expect(await auditCommentContent('可疑内容')).toBeNull();
  });

  test('高于阈值的结论正常生效', async () => {
    options.ai_comment_audit_threshold = '0.8';
    aiRawResponse = '{"passed": false, "confidence": 0.99, "reason": "垃圾广告"}';
    expect((await auditCommentContent('买粉丝加微信'))?.passed).toBe(false);
  });
});

describe('调用失败不能变成误杀', () => {
  test('AI 请求抛错时向上抛，由调用方按未审核处理', async () => {
    aiShouldThrow = new Error('The operation timed out');
    await expect(auditCommentContent('正常评论')).rejects.toThrow();
  });

  test('开关没开时直接返回 null，不发任何请求', async () => {
    options.ai_comment_audit_enabled = 'false';
    aiRawResponse = '{"passed": false, "confidence": 1}';
    expect(await auditCommentContent('随便什么')).toBeNull();
  });
});

describe('审核不再被全局审核开关短路', () => {
  // 这是最主要的问题：comment_moderation 默认 false，原来会在审核之前
  // 就把 status 改成 approved，导致审核那行的 status === 'pending' 永不成立。
  // 这里从「评论最后以什么状态落库」看这条链路。

  /** 走完整的发评论流程，落库状态记在 insertedStatus 里。 */
  async function submit(content: string) {
    insertedStatus = '';
    await createPublicComment(
      { post_id: 31, content, author_name: '访客', author_email: 'guest@example.com' },
      { ip: '203.0.113.9', userAgent: 'Mozilla/5.0', passportToken: '', userId: 0 },
    );
    return insertedStatus;
  }

  test('默认配置（comment_moderation 未开）下，审核依然会被调用', async () => {
    options.ai_comment_audit_enabled = 'true';
    aiRawResponse = '{"passed": true, "confidence": 0.95, "reason": "正常讨论"}';
    await submit('这篇写得不错，讲得很清楚');
    // 模型确实被问了一次
    expect(aiCalls).toBe(1);
  });

  test('AI 判过不通过的评论，不会被后面的自动放行覆盖掉', async () => {
    options.ai_comment_audit_enabled = 'true';
    aiRawResponse = '{"passed": false, "confidence": 0.99, "reason": "垃圾广告"}';
    // 全局审核开关是关的（默认），但 AI 判了不通过 → 落库状态是 spam，不是 approved
    expect(await submit('承接各类推广业务，价格优惠')).toBe('spam');
  });

  test('AI 判过通过的评论，正常走自动放行', async () => {
    options.ai_comment_audit_enabled = 'true';
    aiRawResponse = '{"passed": true, "confidence": 0.95, "reason": "正常讨论"}';
    expect(await submit('这篇写得不错，讲得很清楚')).toBe('approved');
  });

  test('AI 判不出来时按没审过处理，不误杀', async () => {
    options.ai_comment_audit_enabled = 'true';
    aiRawResponse = '我觉得这条评论没问题';
    expect(await submit('这条评论我觉得完全没有问题')).toBe('approved');
  });

  test('审核开关没开时不问模型，直接放行', async () => {
    options.ai_comment_audit_enabled = 'false';
    aiRawResponse = '{"passed": false, "confidence": 1}';
    expect(await submit('随便写点什么内容')).toBe('approved');
    expect(aiCalls).toBe(0);
  });

  test('AI 判不通过但失败动作是留待人工时，评论留在待审而不是被放行', async () => {
    options.ai_comment_audit_enabled = 'true';
    options.ai_comment_audit_fail_action = 'pending';
    aiRawResponse = '{"passed": false, "confidence": 0.99, "reason": "疑似广告"}';
    expect(await submit('承接各类推广业务，价格优惠')).toBe('pending');
  });
});

describe('空提示词回退默认模板', () => {
  test('后台保存的空串不能把空 user content 发给模型', async () => {
    options.ai_comment_audit_prompt = '';
    aiRawResponse = '{"passed": true, "confidence": 0.95, "reason": "正常讨论"}';
    const result = await auditCommentContent('这是一条真实评论');
    expect(result?.passed).toBe(true);
    const messages = JSON.parse(lastRequestBody).messages as { role: string; content: string }[];
    expect(messages[0].content).toContain('你是 Utterlog 博客的评论审核员');
    expect(messages[0].content).toContain('这是一条真实评论');
  });

  test('自定义提示词仍然生效', async () => {
    options.ai_comment_audit_prompt = '自定义规则：{content}';
    aiRawResponse = '{"passed": true, "confidence": 0.95}';
    await auditCommentContent('测试文本');
    const messages = JSON.parse(lastRequestBody).messages as { role: string; content: string }[];
    expect(messages[0].content).toBe('自定义规则：测试文本');
  });
});

describe('老访客邮箱信任与人工审核协同', () => {
  async function submitWith(overrides: Record<string, unknown> = {}, ip = '203.0.113.9') {
    insertedStatus = '';
    await createPublicComment(
      { post_id: 31, content: '这篇写得不错，讲得很清楚', author_name: '访客', author_email: 'guest@example.com', ...overrides },
      { ip, userAgent: 'Mozilla/5.0', passportToken: '', userId: 0 },
    );
    return insertedStatus;
  }

  test('邮箱历史有通过评论时，换 IP + 换浏览器也自动放行且跳过 AI 审核', async () => {
    options.ai_comment_audit_enabled = 'true';
    options.comment_moderation = 'true';
    approvedEmailCount = '1';
    aiRawResponse = '{"passed": false, "confidence": 0.99, "reason": "垃圾广告"}';
    expect(await submitWith({ visitor_id: 'another-browser-uuid' }, '198.51.100.7')).toBe('approved');
    expect(aiCalls).toBe(0);
  });

  test('邮箱信任阈值可调，未达标时不放行', async () => {
    options.comment_trust_approved_min = '2';
    options.comment_moderation = 'true';
    options.ai_comment_audit_enabled = 'false';
    approvedEmailCount = '1';
    expect(await submitWith({}, '198.51.100.7')).toBe('pending');
  });

  test('开启人工审核时，AI 明确判通过仍自动上墙', async () => {
    options.comment_moderation = 'true';
    options.ai_comment_audit_enabled = 'true';
    aiRawResponse = '{"passed": true, "confidence": 0.95, "reason": "正常讨论"}';
    expect(await submitWith()).toBe('approved');
  });

  test('开启人工审核时，AI 未判定仍留待人工', async () => {
    options.comment_moderation = 'true';
    options.ai_comment_audit_enabled = 'true';
    aiRawResponse = '模型没按格式回答';
    expect(await submitWith()).toBe('pending');
  });

  test('开启人工审核且 AI 判不通过（fail_action=pending）时留待人工', async () => {
    options.comment_moderation = 'true';
    options.ai_comment_audit_enabled = 'true';
    options.ai_comment_audit_fail_action = 'pending';
    aiRawResponse = '{"passed": false, "confidence": 0.99, "reason": "疑似广告"}';
    expect(await submitWith()).toBe('pending');
  });
});

describe('评论黑名单', () => {
  async function submitWith(overrides: Record<string, unknown> = {}, ip = '203.0.113.9') {
    insertedStatus = '';
    await createPublicComment(
      {
        post_id: 31,
        content: '光落在纸页上，也落在这几行字里',
        author_name: '正常访客',
        author_email: 'guest@example.com',
        ...overrides,
      },
      { ip, userAgent: 'Mozilla/5.0', passportToken: '', userId: 0 },
    );
    return insertedStatus;
  }

  test('命中黑名单 IP 直接 spam，短路 AI 审核且不被老访客信任放行', async () => {
    options.comment_moderation = 'true';
    options.comment_trust_returning = 'true';
    approvedEmailCount = '5';
    aiRawResponse = '{"passed": true, "confidence": 0.99}';
    expect(await submitWith({}, '180.165.52.240')).toBe('spam');
    expect(aiCalls).toBe(0);
  });

  test('命中黑名单邮箱（换 IP、换作者名）直接 spam', async () => {
    expect(await submitWith({ author_email: 'kelala@htomail.com' }, '198.51.100.20')).toBe('spam');
    expect(aiCalls).toBe(0);
  });

  test('命中黑名单作者名（大小写变体）直接 spam', async () => {
    expect(await submitWith({ author_name: 'BIOTAGE过柱机官方' }, '198.51.100.21')).toBe('spam');
    expect(aiCalls).toBe(0);
  });

  test('可通过 comment_blacklist 选项追加 IP、邮箱、@域名、网站域名与作者名关键词', async () => {
    options.comment_blacklist = ['198.51.100.23', 'spam@example.com', '@junkmail.test', '推广机器人', 'mcthumb.com'].join('\n');
    expect(await submitWith({}, '198.51.100.23')).toBe('spam');
    expect(await submitWith({ author_email: 'spam@example.com' })).toBe('spam');
    expect(await submitWith({ author_email: 'a@junkmail.test' })).toBe('spam');
    expect(await submitWith({ author_name: '推广机器人小助手' })).toBe('spam');
    expect(await submitWith({ author_url: 'https://mcthumb.com/albums' })).toBe('spam');
    expect(await submitWith({ author_url: 'https://www.mcthumb.com/' })).toBe('spam');
    aiRawResponse = '{"passed": true, "confidence": 0.99}';
    expect(await submitWith()).toBe('approved');
  });

  test('网站域名黑名单按主机名整段匹配，不误伤相似域名', async () => {
    options.comment_blacklist = ['mcthumb.com'].join('\n');
    aiRawResponse = '{"passed": true, "confidence": 0.99}';
    expect(await submitWith({ author_url: 'https://notmcthumb.com/' })).toBe('approved');
    expect(await submitWith({ author_url: 'https://mcthumb.com.evil.test/' })).toBe('approved');
  });

  test('Leo 四项（作者名 / 网站 / IP / 邮箱）任一命中即 spam', async () => {
    options.comment_blacklist = ['Leo', 'mcthumb.com', '69.195.161.127', 'leohua100000@gmail.com'].join('\n');
    aiRawResponse = '{"passed": true, "confidence": 0.99}';
    expect(await submitWith({ author_name: 'Leo' })).toBe('spam');
    expect(await submitWith({ author_url: 'https://mcthumb.com/' })).toBe('spam');
    expect(await submitWith({}, '69.195.161.127')).toBe('spam');
    expect(await submitWith({ author_email: 'leohua100000@gmail.com' })).toBe('spam');
  });

  test('正常访客不受黑名单影响', async () => {
    aiRawResponse = '{"passed": true, "confidence": 0.99}';
    expect(await submitWith({ author_name: 'biotage 仪器爱好者' })).toBe('approved');
  });
});

describe('伪装型 SEO 引流评论拦截', () => {
  const leoTemplate = '“精装书都是给不看书的人准备的”这句话太真实了，躺着翻书时厚重精装本确实拿一会儿就手酸。边读《额尔古纳河右岸》边在纸上理人物关系和时间线，反而更能体会到那种森林与时代慢慢消逝的分量。';
  const alexTemplate = '“精装书都是给不看书的人准备的”这句话太精准了，精装本捧久了手腕真吃不消，反而简装本拿在手里随手画人物关系和时间线才最舒服。戴着动态心电图被迫远离电子屏幕，反而静下心一口气读完《额尔古纳河右岸》，也算一次难得的放空，祝身体一切平稳安好！';

  async function submitWith(overrides: Record<string, unknown> = {}, ip = '203.0.113.9') {
    insertedStatus = '';
    await createPublicComment(
      { post_id: 31, author_name: '访客', author_email: 'guest@example.com', ...overrides },
      { ip, userAgent: 'Mozilla/5.0', passportToken: '', userId: 0 },
    );
    return insertedStatus;
  }

  test('AI 审核提示词包含 SEO 引流规则，并携带作者名、邮箱、网址与文章标题', async () => {
    options.ai_comment_audit_prompt = '';
    aiRawResponse = '{"passed": true, "confidence": 0.95}';
    await auditCommentContent('这篇写得不错', {
      authorName: 'Facebook Bold Text Generator',
      authorEmail: 'contact@sabrothers.com',
      authorUrl: 'https://boldify.io/facebook-text-generator',
      postTitle: '2026 年终总结',
    });
    const messages = JSON.parse(lastRequestBody).messages as { role: string; content: string }[];
    const prompt = messages[0].content;
    expect(prompt).toContain('SEO 引流与伪装推广');
    expect(prompt).toContain('Facebook Bold Text Generator');
    expect(prompt).toContain('contact@sabrothers.com');
    expect(prompt).toContain('https://boldify.io/facebook-text-generator');
    expect(prompt).toContain('2026 年终总结');
    // 审核固定低温，避免 provider 默认 0.7 时同一条营销稿判定摇摆
    expect(JSON.parse(lastRequestBody).temperature).toBe(0.2);
  });

  test('换身份改写的模板洗稿评论直接 spam，短路 AI 审核', async () => {
    options.comment_moderation = 'true';
    aiRawResponse = '{"passed": true, "confidence": 0.97, "reason": "正常评论"}';
    recentCommentContents = [leoTemplate];
    expect(await submitWith({ content: alexTemplate, author_name: 'Alex Wang', author_email: 'support@xpaiming.com', author_url: 'https://xpaiming.com' }, '104.28.195.188')).toBe('spam');
    expect(aiCalls).toBe(0);
  });

  test('内容不同的长评论不因查重被误杀', async () => {
    options.comment_moderation = 'true';
    aiRawResponse = '{"passed": true, "confidence": 0.97}';
    recentCommentContents = [leoTemplate];
    const normal = '今年换了几次博客程序，从 Typecho 迁到 Utterlog，最大的感受是数据终于握在自己手里了，明年打算把旧文章慢慢整理一遍，也多写点生活记录。';
    expect(await submitWith({ content: normal })).toBe('approved');
  });

  test('开启人工审核时，带外链的新访客即使 AI 判通过也先留待人工', async () => {
    options.comment_moderation = 'true';
    aiRawResponse = '{"passed": true, "confidence": 0.97, "reason": "正常评论"}';
    expect(await submitWith({ content: '这篇文章写得很真诚，我也在记录自己的年度回顾', author_url: 'https://mcthumb.com/' })).toBe('pending');
    // 不带外链的正常新访客仍自动上墙
    expect(await submitWith({ content: '这篇文章写得很真诚，我也在记录自己的年度回顾' })).toBe('approved');
    // 老访客信任照旧放行，不受外链兜底影响
    approvedEmailCount = '1';
    expect(await submitWith({ content: '这篇文章写得很真诚，我也在记录自己的年度回顾', author_url: 'https://mcthumb.com/' })).toBe('approved');
  });
});

describe('Utterlog Passport 不再绕过验证码与人工审核', () => {
  const token = 'valid-passport-token';
  const passport = { success: true, data: { valid: true, utterlog_id: 'u-1', email: 'guest@example.com' } };

  async function submitWith(overrides: Record<string, unknown> = {}, ip = '203.0.113.9', passportToken = token) {
    insertedStatus = '';
    await createPublicComment(
      {
        post_id: 31,
        content: '这篇写得不错，讲得很清楚，明年继续来读',
        author_name: '访客',
        author_email: 'guest@example.com',
        ...overrides,
      },
      { ip, userAgent: 'Mozilla/5.0', passportToken, userId: 0 },
    );
    return insertedStatus;
  }

  test('持有效通行证仍逃不过黑名单与模板查重，且短路 AI 审核', async () => {
    passportResponse = passport;
    options.comment_blacklist = '203.0.113.9';
    expect(await submitWith()).toBe('spam');
    options.comment_blacklist = '';
    recentCommentContents = [
      '“精装书都是给不看书的人准备的”这句话太真实了，躺着翻书时厚重精装本确实拿一会儿就手酸。边读《额尔古纳河右岸》边在纸上理人物关系和时间线，反而更能体会到那种森林与时代慢慢消逝的分量。',
    ];
    expect(await submitWith({
      content: '“精装书都是给不看书的人准备的”这句话太精准了，精装本捧久了手腕真吃不消，反而简装本拿在手里随手画人物关系和时间线才最舒服。戴着动态心电图被迫远离电子屏幕，反而静下心一口气读完《额尔古纳河右岸》，也算一次难得的放空，祝身体一切平稳安好！',
    })).toBe('spam');
    expect(aiCalls).toBe(0);
  });

  test('通行证邮箱与投稿邮箱不一致时不免审', async () => {
    passportResponse = passport;
    options.comment_moderation = 'true';
    // AI 未给出结论时，passport 不能再把评论顶成 approved
    aiRawResponse = '模型没按格式回答';
    expect(await submitWith({ author_email: 'someone-else@example.com' })).toBe('pending');
  });

  test('通行证邮箱一致且无外链时照旧免审，带外链时留待人工', async () => {
    passportResponse = passport;
    options.comment_moderation = 'true';
    expect(await submitWith()).toBe('approved');
    expect(await submitWith({ author_url: 'https://promo.example.com/' })).toBe('pending');
  });

  test('关闭「信任历史访客」时通行证也不免审', async () => {
    passportResponse = passport;
    options.comment_moderation = 'true';
    options.comment_trust_returning = 'false';
    aiRawResponse = '模型没按格式回答';
    expect(await submitWith()).toBe('pending');
  });
});

describe('严格人工审核开关（comment_moderation_strict）', () => {
  async function submitWith(overrides: Record<string, unknown> = {}, userId = 0, passportToken = '') {
    insertedStatus = '';
    await createPublicComment(
      {
        post_id: 31,
        content: '这篇写得不错，讲得很清楚，明年继续来读',
        author_name: '访客',
        author_email: 'guest@example.com',
        ...overrides,
      },
      { ip: '203.0.113.9', userAgent: 'Mozilla/5.0', passportToken, userId },
    );
    return insertedStatus;
  }

  test('开启严格审核时，AI 判通过、无外链的新访客也一律 pending', async () => {
    options.comment_moderation = 'true';
    options.comment_moderation_strict = 'true';
    aiRawResponse = '{"passed": true, "confidence": 0.99, "reason": "正常讨论"}';
    expect(await submitWith()).toBe('pending');
  });

  test('开启严格审核时，老访客邮箱信任照旧放行并跳过 AI 审核', async () => {
    options.comment_moderation = 'true';
    options.comment_moderation_strict = 'true';
    approvedEmailCount = '5';
    aiRawResponse = '{"passed": false, "confidence": 0.99, "reason": "垃圾广告"}';
    expect(await submitWith()).toBe('approved');
    expect(aiCalls).toBe(0);
  });

  test('开启严格审核时，持有效通行证的新访客仍 pending，且不请求身份服务', async () => {
    options.comment_moderation = 'true';
    options.comment_moderation_strict = 'true';
    passportResponse = { success: true, data: { valid: true, utterlog_id: 'u-1', email: 'guest@example.com' } };
    aiRawResponse = '{"passed": true, "confidence": 0.99}';
    expect(await submitWith({}, 0, 'valid-passport-token')).toBe('pending');
    expect(passportCalls).toBe(0);
  });

  test('开启严格审核且历史通过数未达阈值时，按新访客进待审核', async () => {
    options.comment_moderation = 'true';
    options.comment_moderation_strict = 'true';
    options.comment_trust_approved_min = '2';
    approvedEmailCount = '1';
    aiRawResponse = '{"passed": true, "confidence": 0.99}';
    expect(await submitWith()).toBe('pending');
  });

  test('开启严格审核时，反垃圾仍然生效：黑名单 spam', async () => {
    options.comment_moderation = 'true';
    options.comment_moderation_strict = 'true';
    options.comment_blacklist = '203.0.113.9';
    expect(await submitWith()).toBe('spam');
    expect(aiCalls).toBe(0);
  });

  test('开启严格审核时，站长本人会话仍直发 approved', async () => {
    options.comment_moderation = 'true';
    options.comment_moderation_strict = 'true';
    expect(await submitWith({}, 1)).toBe('approved');
  });

  test('关闭严格审核时，原有 AI 判通过自动放行保持不变', async () => {
    options.comment_moderation = 'true';
    options.comment_moderation_strict = 'false';
    aiRawResponse = '{"passed": true, "confidence": 0.99}';
    expect(await submitWith()).toBe('approved');
  });

  test('未开启人工审核时，严格开关不影响自动放行', async () => {
    options.comment_moderation = 'false';
    options.comment_moderation_strict = 'true';
    aiRawResponse = '{"passed": true, "confidence": 0.99}';
    expect(await submitWith()).toBe('approved');
  });
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});
