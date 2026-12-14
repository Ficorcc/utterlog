import { describe, expect, test } from 'bun:test';
import {
  commentOwnerHash,
  publicVisitorAlias,
  sameVisitor,
} from '../src/backend/services/visitor-identity';
import { toPublicOnlineVisitor } from '../src/backend/services/tracking';

/**
 * 访客标识的签名方案。
 *
 * 访客标识是浏览器 localStorage 里的 UUID，客户端自报。它要能当「还是那个
 * 浏览器」的凭据，又不能变成「谁抄到都能冒充」的钥匙 —— 所以一律比签名。
 */
describe('访客标识的签名比对', () => {
  test('同一个访客标识的签名一致，不同的不一致', () => {
    expect(sameVisitor('visitor-a', 'visitor-a')).toBe(true);
    expect(sameVisitor('visitor-a', 'visitor-b')).toBe(false);
  });

  test('空值一律当没有 —— 空对空不算同一个人', () => {
    expect(sameVisitor('', '')).toBe(false);
    expect(sameVisitor('visitor-a', '')).toBe(false);
    expect(sameVisitor('', 'visitor-a')).toBe(false);
  });

  test('签名不是访客标识明文，也不从明文推得出来', () => {
    const hash = commentOwnerHash('visitor-a');
    expect(hash).not.toContain('visitor-a');
    expect(hash).not.toBe('visitor-a');
    expect(hash.length).toBeGreaterThanOrEqual(32);
  });
});

describe('访客标识的公开别名', () => {
  test('同一个访客每次拿到同一个别名，不同访客拿到不同的', () => {
    expect(publicVisitorAlias('visitor-a')).toBe(publicVisitorAlias('visitor-a'));
    expect(publicVisitorAlias('visitor-a')).not.toBe(publicVisitorAlias('visitor-b'));
  });

  test('别名里没有原值，外面的人推不出访客标识', () => {
    const alias = publicVisitorAlias('visitor-a');
    expect(alias).not.toContain('visitor-a');
    expect(alias).not.toBe('visitor-a');
  });

  test('没有访客标识就没有别名', () => {
    expect(publicVisitorAlias('')).toBe('');
  });
});

describe('公开的在线访客条目', () => {
  const row = {
    visitor_id: 'visitor-a',
    path: '/archives/1',
    ts: 1_800_000_000,
    ip: '203.0.113.7',
    name: '老访客',
    avatar: 'https://example.com/avatar.png',
    country: 'CN',
    country_code: 'CN',
    region: '广东',
    city: '深圳',
  };

  test('访客标识换成了公开别名，原值不外发', () => {
    const item = toPublicOnlineVisitor(row);
    expect(item.visitor_id).toBe(publicVisitorAlias('visitor-a'));
    expect(item.visitor_id).not.toContain('visitor-a');
  });

  test('完整 IP 不外发，只给脱敏值；正在看的页面也不给', () => {
    const item = toPublicOnlineVisitor(row) as Record<string, unknown>;
    expect(item.ip_masked).toBeTruthy();
    expect(String(item.ip_masked)).not.toBe(row.ip);
    expect(item.path).toBeUndefined();
  });
});
