import { beforeAll, describe, expect, mock, test } from 'bun:test';

/**
 * 公开的 option 接口只能返回白名单里的键。
 *
 * 起因是线上实测：匿名访客 GET /api/v1/options 一次就拿到整张 options 表，
 * 里面混着微信 OpenID、Telegram 会话 id、站长邮箱、SMTP 主机名、AI 服务
 * 配置这些个人信息。原来的过滤是「后缀像密钥就挡掉」的黑名单 —— 上面这些
 * 键一个都不以密钥后缀结尾，于是整表漏了出去。
 *
 * 这里的断言全部落在「响应里有没有那个键」上，不看源码文本。
 */

const OPTION_ROWS = [
  { name: 'site_timezone', value: 'Asia/Shanghai' },
  { name: 'site_title', value: '站长的博客' },
  { name: 'beian_icp', value: '京ICP备00000000号' },
  { name: 'beian_gongan', value: '11010102000000' },
  { name: 'theme_footer_icons', value: '[]' },
  { name: 'link_groups', value: '[]' },
  { name: 'mapbox_access_token', value: 'pk.public-token' },
  { name: 'amap_js_api_key', value: 'amap.public-web-key' },
  { name: 'amap_js_security_code', value: 'amap.public-security-code' },
  { name: 'social_github', value: 'https://github.com/example' },
  { name: 'plugin_hello_enabled', value: '1' },
  { name: 'admin_email', value: 'owner@example.com' },
  { name: 'email_from', value: 'no-reply@example.com' },
  { name: 'smtp_user', value: 'smtp-user' },
  { name: 'smtp_host', value: 'smtp.example.com' },
  { name: 'smtp_port', value: '465' },
  { name: 'smtp_pass', value: 'super-secret' },
  { name: 'wechat_allowed_users', value: 'oOpenIdOne,oOpenIdTwo' },
  { name: 'telegram_chat_id', value: '-100123456' },
  { name: 'telegram_discovered_chats', value: '[{"id":1}]' },
  { name: 'telegram_bot_token', value: 'bot-token' },
  { name: 'ai_system_prompt', value: 'you are a helpful assistant' },
  { name: 'ai_data_permissions', value: '["posts"]' },
  { name: 'utterlog_site_id', value: 'site-uuid-1' },
  { name: 'comment_trust_returning', value: 'true' },
  { name: 'install_session', value: 'session-token' },
];

/** 当前测试里扮演登录用户的角色与令牌版本。 */
let currentRole = 'user';
let currentTokenVersion = 1;

mock.module('../src/backend/db/helpers', () => ({
  one: async (query: string) => {
    if (query.includes('users') && query.includes('token_version')) {
      return { role: currentRole, status: 'active', token_version: currentTokenVersion };
    }
    if (query.includes('information_schema')) return { column_name: 'status' };
    return null;
  },
  many: async (query: string) => {
    if (query.includes('options')) return OPTION_ROWS;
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
  verifyAccessToken: async () => ({ userId: 7, tokenVersion: currentTokenVersion, payload: { type: 'access' } }),
  verifyRefreshToken: async () => ({ userId: 7, tokenVersion: currentTokenVersion, payload: { type: 'refresh' } }),
  verifyToken: async () => ({ userId: 7, tokenVersion: currentTokenVersion, payload: { type: 'access' } }),
  signAccessToken: async () => ({ token: 'x', expiresAt: 0 }),
  signRefreshToken: async () => ({ token: 'x' }),
}));

let publicRoute: typeof import('../src/routes/api/v1/options');
let adminRoute: typeof import('../src/routes/api/v1/admin/options');

beforeAll(async () => {
  publicRoute = await import('../src/routes/api/v1/options');
  adminRoute = await import('../src/routes/api/v1/admin/options');
});

async function callPublic() {
  const handler = publicRoute.Route.options.server.handlers.GET as (args: any) => Promise<Response>;
  const res = await handler({ request: new Request('http://localhost/api/v1/options') });
  return res.json() as Promise<{ success: boolean; data: Record<string, string> }>;
}

async function callAdmin(headers: Record<string, string> = {}) {
  const handler = adminRoute.Route.options.server.handlers.GET as (args: any) => Promise<Response>;
  return handler({
    request: new Request('http://localhost/api/v1/admin/options', { headers }),
  });
}

describe('公开的 option 接口', () => {
  test('匿名访客只拿到白名单里的键', async () => {
    const body = await callPublic();
    expect(body.success).toBe(true);
    const data = body.data;
    // 前台真的读到的键要在
    expect(data.link_groups).toBe('[]');
    expect(data.site_timezone).toBe('Asia/Shanghai');
    expect(data.amap_js_api_key).toBe('amap.public-web-key');
    expect(data.amap_js_security_code).toBe('amap.public-security-code');
    expect(data.mapbox_access_token).toBe('pk.public-token');
    expect(data.social_github).toBe('https://github.com/example');
    expect(data.plugin_hello_enabled).toBe('1');
    // 页脚直接 GET 这个接口要用的键
    expect(data.site_title).toBe('站长的博客');
    expect(data.beian_icp).toBe('京ICP备00000000号');
    expect(data.beian_gongan).toBe('11010102000000');
    expect(data.theme_footer_icons).toBe('[]');
  });

  test('个人信息一个都不下发', async () => {
    const body = await callPublic();
    const data = body.data;
    for (const key of [
      'admin_email', 'email_from', 'smtp_user', 'smtp_host', 'smtp_port', 'smtp_pass',
      'wechat_allowed_users', 'telegram_chat_id', 'telegram_discovered_chats', 'telegram_bot_token',
      'ai_system_prompt', 'ai_data_permissions', 'utterlog_site_id', 'comment_trust_returning',
      'install_session',
    ]) {
      expect(data[key]).toBeUndefined();
    }
  });

  test('整份响应里搜不到任何邮箱明文', async () => {
    const body = await callPublic();
    expect(JSON.stringify(body)).not.toContain('owner@example.com');
    expect(JSON.stringify(body)).not.toContain('no-reply@example.com');
  });

  test('登录成普通用户也一样只拿到白名单', async () => {
    currentRole = 'user';
    try {
      const body = await callPublic();
      expect(body.data.admin_email).toBeUndefined();
      expect(body.data.link_groups).toBe('[]');
    } finally {
      currentRole = 'user';
    }
  });
});

describe('管理员的 option 接口', () => {
  test('匿名访问被挡下', async () => {
    const res = await callAdmin();
    expect(res.status).toBe(401);
  });

  test('普通用户访问被挡下', async () => {
    currentRole = 'user';
    try {
      const res = await callAdmin({ authorization: 'Bearer x' });
      expect(res.status).toBe(403);
    } finally {
      currentRole = 'user';
    }
  });

  test('管理员能读到整张表（后台设置页要回填）', async () => {
    currentRole = 'admin';
    try {
      const res = await callAdmin({ authorization: 'Bearer x' });
      expect(res.status).toBe(200);
      const body = await res.json() as { data: Record<string, string> };
      expect(body.data.admin_email).toBe('owner@example.com');
      expect(body.data.link_groups).toBe('[]');
    } finally {
      currentRole = 'user';
    }
  });
});
