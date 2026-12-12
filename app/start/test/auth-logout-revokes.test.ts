import { describe, expect, mock, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 「登出」必须真的把令牌送到服务端，服务端才会把令牌版本 +1。
 *
 * 背景（2026-12-12 审计 P1-4 的实测盲区）：
 *   服务端的吊销机制是对的 —— logoutSession 把 users.token_version +1，
 *   之前签发的 access 与 refresh 令牌全部作废（已实测）。
 *   但后台点「登出」时，这条链路是断的：
 *
 *   logout() 先调 authApi.logout()，紧接着同步 clearSession() 把本地令牌清空。
 *   axios 的请求拦截器是**异步**执行的，等它跑到时 accessToken 已经是 null
 *   → 请求不带 Authorization → 服务端收不到、401、token_version 没有 +1 →
 *   .catch(() => {}) 又把 401 静默吞掉。界面上回到了登录页，服务端那把令牌
 *   （access 24 小时、refresh 30 天）却照样有效 —— 正是这次要修的那个 P1。
 *
 * 修法：登出前先把令牌取出来，显式挂到这次请求上。
 */

const __dirname = resolve(fileURLToPath(import.meta.url), '..');
const REPO_ROOT = resolve(__dirname, '..', '..', '..');

/** zustand 的 persist 在没有 localStorage 的环境里会炸 —— 补个最小实现。 */
const storage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
  clear: () => storage.clear(),
  key: () => null,
  length: 0,
};

const adminLogoutCalls: (string | null | undefined)[] = [];
mock.module('../../admin/src/lib/api', () => ({
  authApi: {
    logout: (token?: string | null) => {
      adminLogoutCalls.push(token);
      return Promise.resolve({ data: { success: true } });
    },
  },
}));

const webLogoutCalls: (string | null | undefined)[] = [];
mock.module('../src/web/lib/api', () => ({
  authApi: {
    logout: (token?: string | null) => {
      webLogoutCalls.push(token);
      return Promise.resolve({ data: { success: true } });
    },
  },
}));

const { useAuthStore: useAdminAuthStore } = await import('../../admin/src/lib/store');
const { useAuthStore: useWebAuthStore } = await import('../src/web/lib/store');

describe('登出：令牌必须真的送到服务端', () => {
  test('后台登出把当前令牌交给了登出请求', () => {
    adminLogoutCalls.length = 0;
    useAdminAuthStore.setState({ accessToken: 'admin-token-abc', refreshToken: 'r', isAuthenticated: true });
    useAdminAuthStore.getState().logout();
    expect(adminLogoutCalls).toEqual(['admin-token-abc']);
  });

  test('前台登出把当前令牌交给了登出请求', () => {
    webLogoutCalls.length = 0;
    useWebAuthStore.setState({ accessToken: 'web-token-abc', refreshToken: 'r', isAuthenticated: true });
    useWebAuthStore.getState().logout();
    expect(webLogoutCalls).toEqual(['web-token-abc']);
  });

  test('登出后本地状态照样清干净', () => {
    useAdminAuthStore.getState().logout();
    expect(useAdminAuthStore.getState().accessToken).toBeNull();
    expect(useAdminAuthStore.getState().isAuthenticated).toBe(false);
  });
});

describe('源码：登出请求显式带 Authorization 头', () => {
  const targets = [
    'app/admin/src/lib/api.ts',
    'app/start/src/web/lib/api.ts',
  ];

  for (const target of targets) {
    test(target, () => {
      const src = readFileSync(join(REPO_ROOT, target), 'utf8');
      expect(src).toMatch(/logout:\s*\(accessToken\?:/);
      expect(src).toContain('Authorization: `Bearer ${accessToken}`');
    });
  }

  test('两端 store 的 logout 都不再无参调用 authApi.logout()', () => {
    for (const target of ['app/admin/src/lib/store.ts', 'app/start/src/web/lib/store.ts']) {
      const src = readFileSync(join(REPO_ROOT, target), 'utf8');
      expect(src).not.toMatch(/authApi\.logout\(\)/);
    }
  });
});
