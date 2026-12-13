import { expect, test } from 'bun:test';
import {
  applyContentSecurityPolicy,
  buildContentSecurityPolicy,
  cspHeaderName,
  normalizeCspMode,
  type CspMode,
} from '../src/server/csp';

// CSP 这套东西一旦配错就是「整站白屏」，所以规则本身要有测试钉住：
// 少一条 directive、或者手滑把某个第三方域名删了，线上表现是「脚本不跑」
// ——不是报错，是页面看起来正常但按钮点不动。

function directive(policy: string, name: string): string {
  const found = policy
    .split(';')
    .map((part) => part.trim())
    .find((part) => part === name || part.startsWith(`${name} `));
  if (!found) return '';
  return found.slice(name.length).trim();
}

const policy = buildContentSecurityPolicy();

test('基础指令齐全：default-src / object-src / frame-ancestors / base-uri', () => {
  expect(policy).toContain("default-src 'self'");
  expect(policy).toContain("object-src 'none'");
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).toContain("base-uri 'self'");
  expect(policy).toContain("form-action 'self'");
  expect(policy).toContain('upgrade-insecure-requests');
});

test('script-src 放行本站与实际用到的第三方脚本源', () => {
  const scriptSrc = directive(policy, 'script-src');
  expect(scriptSrc).toContain("'self'");
  expect(scriptSrc).toContain('https://litezoom.dev');
  expect(scriptSrc).toContain('https://id.utterlog.com');
  expect(scriptSrc).toContain('https://api.jieqi.dev');
});

test("script-src 保留 'unsafe-inline'（TanStack 内联脚本 + 后台代码注入）", () => {
  expect(directive(policy, 'script-src')).toContain("'unsafe-inline'");
});

test('script-src-attr 单独堵掉 HTML 内联事件属性', () => {
  expect(directive(policy, 'script-src-attr')).toBe("'none'");
});

test("style-src 含 'unsafe-inline'（全站大量 React 内联 style）", () => {
  const styleSrc = directive(policy, 'style-src');
  expect(styleSrc).toContain("'unsafe-inline'");
  expect(styleSrc).toContain("'self'");
  expect(styleSrc).toContain('https://img.ficor.net');
  expect(styleSrc).toContain('https://static.bluecdn.com');
});

test('img-src / font-src / connect-src / media-src / worker-src / manifest-src 都在', () => {
  for (const name of ['img-src', 'font-src', 'connect-src', 'media-src', 'worker-src', 'manifest-src', 'frame-src']) {
    expect(directive(policy, name)).not.toBe('');
  }
  expect(directive(policy, 'img-src')).toContain('data:');
  expect(directive(policy, 'img-src')).toContain('https://img.ficor.net');
  expect(directive(policy, 'img-src')).toContain('https://img.et');
  expect(directive(policy, 'font-src')).toContain('https://img.ficor.net');
  expect(directive(policy, 'connect-src')).toContain('https://api.mapbox.com');
  expect(directive(policy, 'connect-src')).toContain('https://api.github.com');
});

test('三种 mode 的行为：off 不出 CSP 头，report 只出 Report-Only', () => {
  expect(normalizeCspMode(undefined)).toBe('enforce');
  expect(normalizeCspMode('')).toBe('enforce');
  expect(normalizeCspMode('enforce')).toBe('enforce');
  expect(normalizeCspMode('report')).toBe('report');
  expect(normalizeCspMode('OFF')).toBe('off');
  // 写错的值退回 enforce（安全默认），不能因为打错字就静默关掉防护。
  expect(normalizeCspMode('whatever')).toBe('enforce');

  expect(cspHeaderName('enforce')).toBe('content-security-policy');
  expect(cspHeaderName('report')).toBe('content-security-policy-report-only');
  expect(cspHeaderName('off')).toBeNull();
});

function htmlResponse(): Response {
  return new Response('<!doctype html><html></html>', {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

test('enforce：响应挂 Content-Security-Policy，且带 x-utterlog-csp 探针', async () => {
  const response = applyContentSecurityPolicy(htmlResponse(), 'enforce', policy);
  expect(response.headers.get('content-security-policy')).toBe(policy);
  expect(response.headers.get('content-security-policy-report-only')).toBeNull();
  expect(response.headers.get('x-utterlog-csp')).toBe('enforce');
  expect(await response.text()).toContain('<!doctype html>');
});

test('report：只挂 Report-Only，不挂强制头', () => {
  const response = applyContentSecurityPolicy(htmlResponse(), 'report', policy);
  expect(response.headers.get('content-security-policy-report-only')).toBe(policy);
  expect(response.headers.get('content-security-policy')).toBeNull();
  expect(response.headers.get('x-utterlog-csp')).toBe('report');
});

test('off：不产出任何 CSP 头', () => {
  const response = applyContentSecurityPolicy(htmlResponse(), 'off', policy);
  expect(response.headers.get('content-security-policy')).toBeNull();
  expect(response.headers.get('content-security-policy-report-only')).toBeNull();
});

test('非 HTML 响应不加 CSP（静态资源与 API 不浪费字节）', () => {
  const json = new Response('{}', { headers: { 'content-type': 'application/json' } });
  const applied = applyContentSecurityPolicy(json, 'enforce', policy);
  expect(applied.headers.get('content-security-policy')).toBeNull();
  expect(applied.headers.get('x-utterlog-csp')).toBeNull();

  const js = new Response('console.log(1)', { headers: { 'content-type': 'text/javascript' } });
  expect(applyContentSecurityPolicy(js, 'enforce', policy).headers.get('content-security-policy')).toBeNull();
});

test('CspMode 类型只认这三个值', () => {
  const modes: CspMode[] = ['enforce', 'report', 'off'];
  expect(modes).toHaveLength(3);
});
