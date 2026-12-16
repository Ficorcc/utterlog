import { beforeAll, describe, expect, mock, spyOn, test } from 'bun:test';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import {
  MAX_EXTENSION_ZIP_UNCOMPRESSED_BYTES,
  crc32,
  extractExtensionZip,
  readExtensionZipEntries,
  validateExtensionZipEntries,
} from '../src/backend/backup/zip-safety';

/**
 * 三件事的回归测试：
 *
 * 1. 扩展包解压的体积上限（zip bomb）；
 * 2. 匿名评论编辑的归属凭证（客户端自报的 visitor_id 不再是凭证）；
 * 3. 评论通知发信失败时，日志里不出现邮箱明文。
 */

const NOW = 1_800_000_000;
const VISITOR_A = 'visitor-a';
const VISITOR_B = 'visitor-b';

/** 库里「已经通过审核的历史评论」：老访客判定认邮箱 +（IP 或访客标识签名）。 */
const APPROVED_COMMENTS = [
  { author_email: 'returning@example.com', author_ip: '10.0.0.9', visitor_id: VISITOR_A },
  // 同一个读者换了网络地址（移动网络换基站、宽带重拨），访客标识没变。
  { author_email: 'returning@example.com', author_ip: '10.0.0.77', visitor_id: VISITOR_A },
  // 另一个邮箱也用过同一个访客标识（同一台电脑换邮箱写）。
  { author_email: 'shared@example.com', author_ip: '10.0.0.5', visitor_id: VISITOR_A },
];

/** 编辑时的目标评论。 */
const COMMENT_ROW = { visitor_id: VISITOR_A, created_at: NOW, updated_at: NOW };

const POST = { id: 31, title: '一篇文章', slug: 'hello', type: 'post', allow_comment: null };

const trustQueries: string[] = [];
const visitorQueries: string[] = [];
const updates: { sql: string; params: unknown[] }[] = [];

mock.module('../src/backend/db/helpers', () => ({
  one: async (sql: string, params: unknown[] = []) => {
    // 老访客判定（第一条路）：邮箱 + 服务端看到的 IP 都对得上才算数。
    if (sql.includes('author_email = $1') && sql.includes('author_ip = $2')) {
      trustQueries.push(sql);
      const [email, ip] = params;
      const hits = APPROVED_COMMENTS.filter((row) => row.author_email === email && row.author_ip === ip);
      return { count: String(hits.length) };
    }
    // 短窗口内刷评论的计数
    if (sql.includes('author_ip = $1 and created_at')) return { count: '0' };
    // 匿名评论编辑：读评论本身
    if (sql.includes('coalesce(visitor_id')) return { ...COMMENT_ROW };
    // 文章
    if (sql.includes('allow_comment')) return { ...POST };
    // 回复通知里的文章信息
    if (sql.includes('title, slug')) return { title: '一篇文章', slug: 'hello', type: 'post' };
    return null;
  },
  many: async (sql: string, params: unknown[] = []) => {
    // 老访客判定（第二条路）：取这个邮箱已通过评论里的访客标识，
    // 服务端再逐个比签名 —— SQL 里不比客户端自报的访客标识。
    if (sql.includes('distinct coalesce(visitor_id')) {
      visitorQueries.push(sql);
      const [email] = params;
      return APPROVED_COMMENTS
        .filter((row) => row.author_email === email && row.visitor_id)
        .map((row) => ({ visitor_id: row.visitor_id }));
    }
    return [{ id: 4242 }];
  },
  exec: async (sql: string, params: unknown[] = []) => {
    updates.push({ sql, params });
    return { count: 1 };
  },
  nowUnix: () => NOW,
  intParam: (value: string | undefined, fallback = 0) => Number(value ?? fallback) || fallback,
  pageParams: () => ({ page: 1, perPage: 20 }),
}));

mock.module('../src/backend/db/options', () => ({
  optionValue: async (name: string, fallback = '') => {
    if (name === 'site_url') return 'https://example.com';
    if (name === 'site_title') return 'Utterlog';
    if (name === 'comment_moderation') return 'true';
    if (name === 'comment_trust_returning') return 'true';
    if (name === 'comment_notify_admin') return 'false';
    return fallback;
  },
  saveOption: async () => {},
  invalidateOptionCache: () => {},
  readOptionMap: async () => ({}),
}));

mock.module('../src/backend/email', () => ({
  sendConfiguredEmail: async () => {
    // SMTP 的报错经常把收件人原样带回来 —— 日志里最容易漏邮箱的地方就在这。
    throw new Error('550 5.1.1 <visitor@example.com>: Recipient address rejected');
  },
}));

mock.module('../src/backend/email/templates', () => ({
  emailSite: async () => ({ name: 'Utterlog', url: 'https://example.com' }),
  newCommentEmail: () => '<html></html>',
  commentReplyEmail: () => '<html></html>',
  // services/options.ts 会 import noticeEmail —— mock 少一个导出，
  // 那个模块一被加载就是 SyntaxError（整个测试文件直接挂掉）。
  noticeEmail: () => '<html></html>',
  // ── 下面这些是「被 mock 的模块」的真实导出里本 mock 漏掉的：
  // 少一个导出，被测代码链路上任何模块 import 它就是整文件 SyntaxError。
  htmlEscape: (value: unknown) => String(value ?? ''),
  formatEmailTime: () => '',
  absoluteUrlForTest: (path: string) => path,
  verifyCodeEmail: () => '<html></html>',
  passwordResetEmail: () => '<html></html>',
}));

mock.module('../src/backend/email/comment-reply-unsubscribe', () => ({
  isCommentReplyOptedOut: async () => false,
  commentReplyUnsubscribeUrl: async () => 'https://example.com/unsub?token=x',
  addCommentReplyOptout: async () => {},
  // ── 下面这些是「被 mock 的模块」的真实导出里本 mock 漏掉的：
  // 少一个导出，被测代码链路上任何模块 import 它就是整文件 SyntaxError。
  verifyCommentReplyUnsubscribe: async () => false,
}));

mock.module('../src/backend/email/comment-moderation', () => ({
  commentModerationUrl: async () => 'https://example.com/moderate?token=x',
  // ── 下面这些是「被 mock 的模块」的真实导出里本 mock 漏掉的：
  // 少一个导出，被测代码链路上任何模块 import 它就是整文件 SyntaxError。
  MODERATION_ACTIONS: [] as string[],
  MODERATION_TTL_SECONDS: 0,
  isModerationAction: (value: unknown) => false,
  verifyCommentModeration: async () => false,
}));

mock.module('../src/backend/services/comment-captcha', () => ({
  verifyCommentCaptcha: async () => true,
  // ── 下面这些是「被 mock 的模块」的真实导出里本 mock 漏掉的：
  // 少一个导出，被测代码链路上任何模块 import 它就是整文件 SyntaxError。
  commentCaptchaMode: 'off',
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

mock.module('../src/backend/ai/comments', () => ({
  auditCommentContent: async () => null,
  aiAuditFailAction: async () => 'pending',
  enqueueAiCommentReply: async () => {},
  logAuditDecision: async () => {},
  // ── 下面这些是「被 mock 的模块」的真实导出里本 mock 漏掉的：
  // 少一个导出，被测代码链路上任何模块 import 它就是整文件 SyntaxError。
  startAiQueueRecovery: async () => {},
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

mock.module('../src/backend/geoip', () => ({
  lookupGeoIp: async () => null,
  lookupGeoIpCached: async () => null,
  // ── 下面这些是「被 mock 的模块」的真实导出里本 mock 漏掉的：
  // 少一个导出，被测代码链路上任何模块 import 它就是整文件 SyntaxError。
  lookupCurrentGeoIp: async () => null,
  normalizeGeoProvider: (value: unknown) => value,
  publicIpForGeo: async () => '203.0.113.5',
  resetGeoIpCache: () => {},
}));

let publicWrite: typeof import('../src/backend/services/public-write');
let publicComments: typeof import('../src/backend/services/public-comments');
let commentsService: typeof import('../src/backend/services/comments');

beforeAll(async () => {
  publicWrite = await import('../src/backend/services/public-write');
  publicComments = await import('../src/backend/services/public-comments');
  commentsService = await import('../src/backend/services/comments');
});

// ── zip 构造 ──────────────────────────────────────────────

type ZipEntry = { name: string; data?: string; method?: number; uncompressedSize?: number };

function makeZip(entries: ZipEntry[], declaredCount?: number) {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.from(entry.data || '');
    const method = entry.method ?? 0;
    const payload = method === 8 ? deflateRawSync(raw) : raw;
    const checksum = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(entry.uncompressedSize ?? raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);

    offset += local.length + name.length + payload.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(declaredCount ?? entries.length, 8);
  end.writeUInt16LE(declaredCount ?? entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, ...centralParts, end]);
}

describe('扩展包解压上限', () => {
  test('中央目录声明的解压后体积超限就拒掉', () => {
    const zip = makeZip([
      { name: 'theme/theme.json', data: '{"id":"demo"}', uncompressedSize: 300 * 1024 * 1024 },
    ]);
    expect(() => validateExtensionZipEntries(zip)).toThrow('200 MB');
  });

  test('声明的体积没超，但实际解出来超限就中断（声明值可以伪造）', async () => {
    // 1 MB 的零字节压成 1 KB 上下：声明值很小，解开却远大于上限。
    const zip = makeZip([
      { name: 'theme/theme.json', data: '0'.repeat(1024 * 1024), method: 8 },
    ]);
    expect(() => validateExtensionZipEntries(zip)).not.toThrow();
    const dir = await mkdtemp(join(tmpdir(), 'utterlog-zip-test-'));
    try {
      const entries = readExtensionZipEntries(zip);
      await expect(extractExtensionZip(entries, dir, 64 * 1024)).rejects.toThrow(/解压后体积超过/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('正常的扩展包能校验、能解出来', async () => {
    const zip = makeZip([
      { name: 'theme/theme.json', data: '{"id":"demo"}' },
      { name: 'theme/styles.css', data: 'body{}' },
    ]);
    expect(validateExtensionZipEntries(zip)).toEqual(['theme/theme.json', 'theme/styles.css']);
    const dir = await mkdtemp(join(tmpdir(), 'utterlog-zip-test-'));
    try {
      const written = await extractExtensionZip(readExtensionZipEntries(zip), dir);
      expect(written).toBe(19);
      expect(await readFile(join(dir, 'theme', 'theme.json'), 'utf8')).toBe('{"id":"demo"}');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('条目数上限是绝对的：包里真塞两万条就拒掉', () => {
    const many = Array.from({ length: 20_001 }, (_, index) => ({ name: `f${index}.txt`, data: 'x' }));
    expect(() => validateExtensionZipEntries(makeZip(many))).toThrow('条目过多');
  });

  test('条目数上限不靠包里自报的字段：自报 1 条也按实际条目算', () => {
    const zip = makeZip([
      { name: 'a.txt', data: 'x' },
      { name: 'b.txt', data: 'x' },
      { name: 'c.txt', data: 'x' },
    ], 1);
    expect(() => validateExtensionZipEntries(zip)).toThrow(/中心目录/);
  });

  test('上限常量就是 200 MB', () => {
    expect(MAX_EXTENSION_ZIP_UNCOMPRESSED_BYTES).toBe(200 * 1024 * 1024);
  });
});

describe('扩展包里的目录条目', () => {
  test('含目录条目的包能过校验，目录不落盘，文件照常解出来', async () => {
    // zip -r 生成的包天然带目录条目（theme/、theme/images/），不能因此被拒。
    const zip = makeZip([
      { name: 'theme/' },
      { name: 'theme/theme.json', data: '{"id":"demo"}' },
      { name: 'theme/images/' },
      { name: 'theme/images/logo.png', data: 'PNG' },
    ]);
    expect(validateExtensionZipEntries(zip)).toEqual(['theme/theme.json', 'theme/images/logo.png']);
    const dir = await mkdtemp(join(tmpdir(), 'utterlog-zip-dir-test-'));
    try {
      const written = await extractExtensionZip(readExtensionZipEntries(zip), dir);
      expect(written).toBe(16);
      expect(await readFile(join(dir, 'theme', 'theme.json'), 'utf8')).toBe('{"id":"demo"}');
      expect(await readFile(join(dir, 'theme', 'images', 'logo.png'), 'utf8')).toBe('PNG');
      // 目录条目只是占位，不该多出一个叫 theme 的空文件。
      expect((await stat(join(dir, 'theme'))).isDirectory()).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('目录条目里的路径穿越照样被拒', () => {
    const zip = makeZip([
      { name: '../evil/' },
      { name: 'theme/theme.json', data: '{}' },
    ]);
    expect(() => validateExtensionZipEntries(zip)).toThrow(/不安全路径/);
  });

  test('文件条目的路径穿越照样被拒', () => {
    const zip = makeZip([
      { name: 'theme/theme.json', data: '{}' },
      { name: '../evil.txt', data: 'x' },
    ]);
    expect(() => validateExtensionZipEntries(zip)).toThrow(/不安全路径/);
  });

  test('目录条目也计入条目数上限', () => {
    const many = Array.from({ length: 20_001 }, (_, index) => ({ name: `d${index}/` }));
    expect(() => validateExtensionZipEntries(makeZip(many))).toThrow('条目过多');
  });
});

describe('匿名评论编辑的归属凭证', () => {
  test('访客 B 自称 A 的 visitor_id，改不动这条评论', async () => {
    const before = updates.length;
    await expect(publicWrite.editVisitorComment(4242, { content: 'B 改掉的内容' }, {
      // 兼容分支已经删了：请求体里自报的 visitor_id 一律不算凭证。
      legacyVisitorId: VISITOR_A,
    } as any)).rejects.toBeInstanceOf(publicWrite.PublicWriteError);
    expect(updates.length).toBe(before);
  });

  test('别人伪造的凭证也改不动', async () => {
    await expect(publicWrite.editVisitorComment(4242, { content: '别人改的内容' }, {
      cookieOwnerHash: publicWrite.commentOwnerHash(VISITOR_B),
    })).rejects.toBeInstanceOf(publicWrite.PublicWriteError);
    await expect(publicWrite.editVisitorComment(4242, { content: '别人改的内容' }, {
      cookieOwnerHash: 'forged-hash',
    })).rejects.toBeInstanceOf(publicWrite.PublicWriteError);
  });

  test('作者本人拿着服务端凭证能改自己的评论', async () => {
    const before = updates.length;
    const result = await publicWrite.editVisitorComment(4242, { content: '作者自己改正的内容' }, {
      cookieOwnerHash: publicWrite.commentOwnerHash(VISITOR_A),
    });
    expect(result.id).toBe(4242);
    expect(updates.length).toBe(before + 1);
    expect(String(updates[updates.length - 1].params[0])).toBe('作者自己改正的内容');
  });

  test('发表评论时下发的凭证，正是编辑要认的那一枚', () => {
    const cookie = publicWrite.issueCommentOwnerCookie(4242, VISITOR_A);
    const request = new Request('https://example.com/api/v1/comments/4242/edit', {
      headers: { cookie: `${publicWrite.commentOwnerCookieName(4242)}=${cookie}` },
    });
    const owner = publicWrite.readCommentOwnerCookie(request, 4242);
    expect(owner?.ownerHash).toBe(publicWrite.commentOwnerHash(VISITOR_A));
  });
});

describe('老访客自动放行', () => {
  const baseRequest = {
    ip: '10.0.0.9',
    userAgent: 'test-agent',
    passportToken: '',
    userId: 0,
  };

  test('邮箱和服务端看到的 IP 都对得上，照旧自动放行', async () => {
    const result = await publicComments.createPublicComment({
      post_id: 31,
      author_name: '老访客',
      author_email: 'returning@example.com',
      content: '回来再写一条',
      visitor_id: VISITOR_A,
    }, { ...baseRequest });
    expect(result.status).toBe('approved');
  });

  test('IP 变了但还是那个浏览器（访客标识一致），照样放行 —— 换 IP 的老访客不用重新审', async () => {
    const result = await publicComments.createPublicComment({
      post_id: 31,
      author_name: '老访客',
      author_email: 'returning@example.com',
      content: '换了网络地址再写一条',
      visitor_id: VISITOR_A,
    }, { ...baseRequest, ip: '203.0.113.7' });
    expect(result.status).toBe('approved');
  });

  test('IP 变了、访客标识也换了 —— 重新排队审核', async () => {
    const result = await publicComments.createPublicComment({
      post_id: 31,
      author_name: '陌生人',
      author_email: 'returning@example.com',
      content: '邮箱一样但换了浏览器',
      visitor_id: VISITOR_B,
    }, { ...baseRequest, ip: '203.0.113.7' });
    expect(result.status).toBe('pending');
  });

  test('只自称别人的 visitor_id，不再自动放行', async () => {
    trustQueries.length = 0;
    visitorQueries.length = 0;
    const result = await publicComments.createPublicComment({
      post_id: 31,
      author_name: '冒名者',
      author_email: 'attacker@example.com',
      content: '我其实是老访客',
      visitor_id: VISITOR_A,
    }, { ...baseRequest, ip: '203.0.113.7' });
    expect(result.status).toBe('pending');
    expect(trustQueries.join('\n')).not.toContain('visitor_id');
    // 访客标识只用来取回候选行，服务端再比签名 —— SQL 里绝不拿它直接比库。
    expect([...trustQueries, ...visitorQueries].join('\n')).not.toMatch(/visitor_id\s*=\s*\$\d/);
  });

  test('匿名评论创建时就下发编辑凭证', async () => {
    const result = await publicComments.createPublicComment({
      post_id: 31,
      author_name: '访客',
      author_email: 'visitor@example.com',
      content: '一条普通评论',
      visitor_id: VISITOR_A,
    }, { ...baseRequest, ip: '203.0.113.8' });
    expect(result.ownerCookie).not.toBe('');
    const request = new Request('https://example.com/api/v1/comments/4242/edit', {
      headers: { cookie: `${publicWrite.commentOwnerCookieName(4242)}=${result.ownerCookie}` },
    });
    expect(publicWrite.readCommentOwnerCookie(request, 4242)?.ownerHash)
      .toBe(publicWrite.commentOwnerHash(VISITOR_A));
  });
});

describe('评论通知发信失败时的日志', () => {
  test('日志里不出现邮箱明文（收件人和报错里的回显都不行）', async () => {
    const logged: string[] = [];
    const spy = spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logged.push(args.map((item) => String(item)).join(' '));
    });
    try {
      const result = await commentsService.notifyCommentReply({
        parent: {
          post_id: 31,
          author_name: 'Huo',
          author_email: 'visitor@example.com',
          content: '原评论',
          role: '',
          created_at: NOW - 3600,
        },
        replier: { name: '路过的人', email: 'passerby@example.com' },
        replyId: 1001,
        content: '我也遇到过这个问题',
        now: NOW,
      });
      expect(result.notified).toBe(false);
    } finally {
      spy.mockRestore();
    }
    const output = logged.join('\n');
    expect(output).not.toBe('');
    expect(output).not.toContain('visitor@example.com');
    expect(output).not.toContain('passerby@example.com');
    // 失败原因要留着 —— 那才是排障要的东西。
    expect(output).toContain('550');
  });
});
