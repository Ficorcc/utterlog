import { beforeAll, describe, expect, mock, test } from 'bun:test';

/**
 * 通知 SSE 的令牌校验。
 *
 * 原来这条链路只验签名与账号状态，不比对令牌版本 —— 登出 / 改密码之后，
 * 旧令牌在过期之前照样能开一条通知 SSE。令牌版本对不上就说明这把令牌
 * 已经被作废了（登出、改密码、封禁都会 +1）。
 *
 * 连接开着的时候也要定期回查：令牌作废之后，旧连接要自己断开。
 */

/** 库里当前记着的令牌版本与账号状态。 */
let storedTokenVersion = 3;
let storedStatus = 'active';

mock.module('../src/backend/db/helpers', () => ({
  one: async (query: string) => {
    if (query.includes('users') && query.includes('token_version')) {
      return { status: storedStatus, token_version: storedTokenVersion };
    }
    return null;
  },
  many: async () => [],
  exec: async () => ({ count: 1 }),
  nowUnix: () => 1_700_000_000,
  intParam: (value: string | undefined, fallback = 0) => Number(value ?? fallback) || fallback,
  pageParams: () => ({ page: 1, perPage: 20 }),
}));

mock.module('../src/backend/auth/jwt', () => ({
  verifyAccessToken: async () => ({ userId: 5, tokenVersion: 3, payload: { type: 'access' } }),
  verifyRefreshToken: async () => ({ userId: 5, tokenVersion: 3, payload: { type: 'refresh' } }),
  verifyToken: async () => ({ userId: 5, tokenVersion: 3, payload: { type: 'access' } }),
  signAccessToken: async () => ({ token: 'x', expiresAt: 0 }),
  signRefreshToken: async () => ({ token: 'x' }),
}));

let notifications: typeof import('../src/backend/services/notifications');

beforeAll(async () => {
  notifications = await import('../src/backend/services/notifications');
});

describe('通知 SSE 的令牌', () => {
  test('缺少令牌直接被挡下', async () => {
    await expect(notifications.notificationStreamUser('')).rejects.toBeInstanceOf(notifications.NotificationServiceError);
  });

  test('令牌版本对得上才放行', async () => {
    storedTokenVersion = 3;
    storedStatus = 'active';
    const session = await notifications.notificationStreamUser('valid-token');
    expect(session.userId).toBe(5);
    expect(session.tokenVersion).toBe(3);
  });

  test('令牌版本对不上（令牌已被作废）一律拒绝', async () => {
    storedTokenVersion = 4;
    try {
      await expect(notifications.notificationStreamUser('stale-token')).rejects.toBeInstanceOf(notifications.NotificationServiceError);
    } finally {
      storedTokenVersion = 3;
    }
  });

  test('账号被停用也拒绝', async () => {
    storedStatus = 'disabled';
    try {
      await expect(notifications.notificationStreamUser('valid-token')).rejects.toBeInstanceOf(notifications.NotificationServiceError);
    } finally {
      storedStatus = 'active';
    }
  });
});

describe('令牌作废之后 SSE 连接要断开', () => {
  test('连接开着的时候令牌被作废，流自己结束', async () => {
    storedTokenVersion = 3;
    storedStatus = 'active';
    const response = notifications.notificationEventStream({ userId: 5, tokenVersion: 3 }, { checkIntervalMs: 10 });
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    expect(new TextDecoder().decode(first.value)).toContain('connected');

    // 模拟登出：库里把令牌版本 +1
    storedTokenVersion = 4;

    const closed = await Promise.race([
      reader.read().then((r) => r.done),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1000)),
    ]);
    expect(closed).toBe(true);
    storedTokenVersion = 3;
  });
});
