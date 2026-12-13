import { describe, expect, test } from 'bun:test';
import {
  geoHeaders,
  ipMatchesTrustedProxy,
  isTrustedProxyPeer,
  normalizeCountryPair,
} from '../src/backend/services/tracking';

/**
 * 属地写入口径 + 可信代理判定。
 *
 * CF-IPCountry 这类头客户端能自己带，不校验就等于让访客往统计里随便写
 * 国家码；国家名/代码各写各的，同一个国家会在统计里裂成两行。
 */
describe('geo headers from trusted proxies', () => {
  test('ignores geo headers when the peer is not a trusted proxy', () => {
    const request = new Request('https://example.test/track', {
      headers: { 'cf-ipcountry': 'ZZ', 'cf-region': 'Fake', 'x-real-ip': '203.0.113.10' },
    });
    expect(isTrustedProxyPeer(request, [])).toBe(false);
    expect(geoHeaders(request, false)).toEqual({
      country: '', countryName: '', region: '', city: '', latitude: 0, longitude: 0,
    });
  });

  test('accepts geo headers only when the peer address matches the trusted list', () => {
    const request = new Request('https://example.test/track', {
      headers: { 'cf-ipcountry': 'cn', 'cf-region': 'Beijing', 'x-real-ip': '198.51.100.7' },
    });
    expect(isTrustedProxyPeer(request, ['198.51.100.0/24'])).toBe(true);
    expect(isTrustedProxyPeer(request, ['203.0.113.0/24'])).toBe(false);
    expect(geoHeaders(request, true)).toMatchObject({ country: 'CN', countryName: '中国', region: 'Beijing' });
  });

  test('a missing peer address is never trusted', () => {
    const request = new Request('https://example.test/track', { headers: { 'cf-ipcountry': 'US' } });
    expect(isTrustedProxyPeer(request, ['0.0.0.0/0'])).toBe(false);
  });

  test('matches exact addresses and CIDR ranges', () => {
    expect(ipMatchesTrustedProxy('127.0.0.1', '127.0.0.1')).toBe(true);
    expect(ipMatchesTrustedProxy('127.0.0.2', '127.0.0.1')).toBe(false);
    expect(ipMatchesTrustedProxy('10.1.2.3', '10.0.0.0/8')).toBe(true);
    expect(ipMatchesTrustedProxy('11.1.2.3', '10.0.0.0/8')).toBe(false);
    expect(ipMatchesTrustedProxy('10.0.0.0', '10.0.0.0/8')).toBe(true);
    expect(ipMatchesTrustedProxy('not-an-ip', '10.0.0.0/8')).toBe(false);
    expect(ipMatchesTrustedProxy('10.0.0.1', '10.0.0.0/33')).toBe(false);
  });
});

describe('country write contract', () => {
  test('normalizes to a two letter upper-case code and a fixed name', () => {
    expect(normalizeCountryPair('cn')).toEqual({ code: 'CN', name: '中国' });
    expect(normalizeCountryPair('us')).toEqual({ code: 'US', name: '美国' });
    expect(normalizeCountryPair(' JP ')).toEqual({ code: 'JP', name: '日本' });
  });

  test('keeps the given name for codes that have no canonical name', () => {
    expect(normalizeCountryPair('ZZ', 'Nowhere')).toEqual({ code: 'ZZ', name: 'Nowhere' });
    expect(normalizeCountryPair('ZZ')).toEqual({ code: 'ZZ', name: 'ZZ' });
  });

  test('drops values that are not two letter codes', () => {
    expect(normalizeCountryPair('T1', 'Something')).toEqual({ code: '', name: 'Something' });
    expect(normalizeCountryPair('')).toEqual({ code: '', name: '' });
  });
});
