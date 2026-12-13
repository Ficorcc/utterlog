import { describe, expect, test } from 'bun:test';
import {
  FEDERATION_REPLAY_WINDOW_SECONDS,
  federationSignaturePayload,
  signFederationRequest,
  verifyFederationRequest,
} from '../src/backend/federation/signature';

const SECRET = 'a'.repeat(64);
const OTHER_SECRET = 'b'.repeat(64);

const base = {
  method: 'POST',
  path: '/api/v1/comments/federated',
  timestamp: '1800000000',
  body: '{"post_id":1,"content":"hello"}',
};

describe('联邦请求签名', () => {
  test('签名与验签能对上', () => {
    const signature = signFederationRequest(SECRET, base);
    expect(verifyFederationRequest(SECRET, { ...base, signature, now: 1800000000 })).toEqual({ ok: true });
  });

  test('待签串把方法、路径、时间戳、请求体都算进去了', () => {
    const payload = federationSignaturePayload(base);
    expect(payload.split('\n')).toHaveLength(4);
    expect(payload.startsWith('POST\n/api/v1/comments/federated\n1800000000\n')).toBe(true);
  });

  test('改了正文就验不过', () => {
    const signature = signFederationRequest(SECRET, base);
    const tampered = { ...base, body: '{"post_id":1,"content":" hacked "}' };
    const result = verifyFederationRequest(SECRET, { ...tampered, signature, now: 1800000000 });
    expect(result.ok).toBe(false);
  });

  test('换了密钥就验不过', () => {
    const signature = signFederationRequest(SECRET, base);
    const result = verifyFederationRequest(OTHER_SECRET, { ...base, signature, now: 1800000000 });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toBe('mismatch');
  });

  test('时间戳超出窗口就拒 —— 防重放', () => {
    const signature = signFederationRequest(SECRET, base);
    const stale = verifyFederationRequest(SECRET, {
      ...base, signature, now: 1800000000 + FEDERATION_REPLAY_WINDOW_SECONDS + 1,
    });
    expect(stale.ok).toBe(false);
    expect(stale.ok === false && stale.reason).toBe('stale_timestamp');
  });

  test('时间戳超前太多也拒', () => {
    const signature = signFederationRequest(SECRET, base);
    const future = verifyFederationRequest(SECRET, { ...base, signature, now: 1800000000 - 3600 });
    expect(future.ok).toBe(false);
    expect(future.ok === false && future.reason).toBe('stale_timestamp');
  });

  test('时间戳不是整数就拒', () => {
    const result = verifyFederationRequest(SECRET, { ...base, timestamp: 'abc', signature: 'x', now: 1800000000 });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toBe('bad_timestamp');
  });

  test('缺签名就拒', () => {
    const result = verifyFederationRequest(SECRET, { ...base, signature: '', now: 1800000000 });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toBe('missing_signature');
  });

  test('站点没配密钥就拒 —— 不能因为「没配」就放行', () => {
    const signature = signFederationRequest(SECRET, base);
    const result = verifyFederationRequest('', { ...base, signature, now: 1800000000 });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toBe('not_configured');
  });
});
