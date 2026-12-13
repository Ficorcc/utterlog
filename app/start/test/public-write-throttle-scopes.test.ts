import { beforeEach, describe, expect, test } from 'bun:test';
import { checkPublicWriteThrottle, resetPublicWriteThrottle } from '../src/server/public-write-throttle';

/**
 * 匿名写接口的限流额度。
 *
 * 这些接口以前完全没有频控：说说评论、匿名评论编辑、点赞、位置反查都能被
 * 脚本无限打。这里逐个作用域断言「放行到第 N 次、第 N+1 次返回 429」。
 */
const SCOPES = [
  { scope: 'moments:comment', max: 10 },
  { scope: 'comments:edit', max: 10 },
  { scope: 'comments:like', max: 60 },
  { scope: 'moments:like', max: 60 },
  { scope: 'location:reverse', max: 20 },
];

describe('匿名写接口的限流作用域', () => {
  beforeEach(() => resetPublicWriteThrottle());

  for (const { scope, max } of SCOPES) {
    test(`${scope}：第 ${max} 次放行，第 ${max + 1} 次拦下`, () => {
      for (let i = 0; i < max; i += 1) {
        expect(checkPublicWriteThrottle(scope, '1.2.3.4')).toBeNull();
      }
      const blocked = checkPublicWriteThrottle(scope, '1.2.3.4');
      expect(blocked?.status).toBe(429);
      const retryAfter = Number(blocked?.headers.get('retry-after'));
      expect(retryAfter).toBeGreaterThan(0);
      // 拦截是有期限的：最迟一个窗口后恢复，不是永久封禁。
      expect(retryAfter).toBeLessThanOrEqual(600);
    });
  }

  test('说说评论连续发 10 条不误伤，第 11 条才拦', () => {
    for (let i = 0; i < 10; i += 1) {
      expect(checkPublicWriteThrottle('moments:comment', '10.0.0.1')).toBeNull();
    }
    expect(checkPublicWriteThrottle('moments:comment', '10.0.0.1')?.status).toBe(429);
    // 别人的 IP 不受影响。
    expect(checkPublicWriteThrottle('moments:comment', '10.0.0.2')).toBeNull();
  });

  test('作用域之间互不牵连', () => {
    for (let i = 0; i < 20; i += 1) checkPublicWriteThrottle('location:reverse', '10.0.0.3');
    expect(checkPublicWriteThrottle('location:reverse', '10.0.0.3')?.status).toBe(429);
    expect(checkPublicWriteThrottle('moments:comment', '10.0.0.3')).toBeNull();
    expect(checkPublicWriteThrottle('comments:like', '10.0.0.3')).toBeNull();
  });

  test('429 响应体是标准错误结构', async () => {
    for (let i = 0; i < 20; i += 1) checkPublicWriteThrottle('location:reverse', '9.9.9.9');
    const blocked = checkPublicWriteThrottle('location:reverse', '9.9.9.9');
    const body = await blocked!.json() as { success: boolean; error: { code: string } };
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('RATE_LIMITED');
  });
});
