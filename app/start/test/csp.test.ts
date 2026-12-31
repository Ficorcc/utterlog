import { expect, test } from 'bun:test';
import {
  applyContentSecurityPolicy,
  buildContentSecurityPolicy,
  cspForPathname,
  cspHeaderName,
  extractInjectedOrigins,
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
  // litezoom 已自托管到 /static/litezoom.min.js，不再放行外链第三方域名。
  expect(scriptSrc).not.toContain('https://litezoom.dev');
  expect(scriptSrc).not.toContain('https://www.googletagmanager.com');
  expect(scriptSrc).not.toContain('https://unpkg.com');
  expect(scriptSrc).toContain('https://id.utterlog.com');
  expect(scriptSrc).toContain('https://api.jieqi.dev');
});

test("script-src 保留 'unsafe-inline'（TanStack 内联脚本 + 后台代码注入）", () => {
  expect(directive(policy, 'script-src')).toContain("'unsafe-inline'");
});

test("script-src 放行 'wasm-unsafe-eval'（mapbox-gl blob worker 编译 WASM）但不放开 eval", () => {
  const scriptSrc = directive(policy, 'script-src');
  expect(scriptSrc).toContain("'wasm-unsafe-eval'");
  expect(scriptSrc).not.toContain("'unsafe-eval'");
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

test('script-src / connect-src 同时放行高德与 Mapbox（两者竞速、最快胜出）', () => {
  expect(directive(policy, 'script-src')).toContain('https://webapi.amap.com');
  expect(directive(policy, 'script-src')).toContain('https://jsapi.amap.com');
  expect(directive(policy, 'script-src')).toContain('https://api.mapbox.com');
  const connectSrc = directive(policy, 'connect-src');
  expect(connectSrc).toContain('https://webapi.amap.com');
  expect(connectSrc).toContain('https://jsapi.amap.com');
  expect(connectSrc).toContain('https://*.amap.com');
  expect(connectSrc).toContain('https://restapi.amap.com');
  expect(connectSrc).toContain('https://*.is.autonavi.com');
  expect(connectSrc).toContain('https://api.mapbox.com');
  expect(connectSrc).toContain('https://events.mapbox.com');
  expect(directive(policy, 'img-src')).toContain('https://api.mapbox.com');
  expect(directive(policy, 'worker-src')).toContain('blob:');
});

test('img-src / font-src / connect-src / media-src / worker-src / manifest-src 都在', () => {
  for (const name of ['img-src', 'font-src', 'connect-src', 'media-src', 'worker-src', 'manifest-src', 'frame-src']) {
    expect(directive(policy, name)).not.toBe('');
  }
  expect(directive(policy, 'img-src')).toContain('data:');
  expect(directive(policy, 'img-src')).toContain('https://img.ficor.net');
  expect(directive(policy, 'img-src')).toContain('https://img.et');
  expect(directive(policy, 'font-src')).toContain('https://img.ficor.net');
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

// ---- 自建统计域名（上线当天踩过的坑：漏一个域名 = 每分钟丢一段 PV）----
//
// 事故经过：CSP 上线时白名单里没有 stats.ficor.net，统计脚本被静默拦下，
// 页面看起来完全正常，只是统计再也不涨。回归测试必须钉住这个域名。

test('script-src / connect-src 都放行自建统计域名', () => {
  const scriptSrc = directive(policy, 'script-src');
  const connectSrc = directive(policy, 'connect-src');
  expect(scriptSrc).toContain('https://stats.ficor.net');
  expect(connectSrc).toContain('https://stats.ficor.net');
});

test('走 XHR 的第三方域名必须同时出现在 connect-src（script-src 放行不等于能发请求）', () => {
  // 山影主题的日历挂件是 fetch 出去的：script-src 里放行了 api.jieqi.dev，
  // connect-src 里没有 → 请求被静默拦掉，日历拿不到数据而页面其它部分正常。
  // 这个漏项是 report-only 灰度期间靠服务端 report-uri 抓到的。
  const connectSrc = directive(policy, 'connect-src');
  expect(connectSrc).toContain('https://api.jieqi.dev');
  expect(connectSrc).toContain('https://stats.ficor.net');
});

test('frame-src 放行通行证脚本的身份检查 iframe', () => {
  // passport.js 会创建 id.utterlog.com/passport/check 的隐藏 iframe。
  // 拦了它，通行证识别静默失效：能留言，但「已验证身份」徽标不出现。
  expect(directive(policy, 'frame-src')).toContain('https://id.utterlog.com');
});

test('extractInjectedOrigins 从后台注入内容里取出第三方 origin', () => {
  const html = '<script defer src="https://stats.ficor.net/script.js" data-domain="ficor.net"></script>';
  expect(extractInjectedOrigins(html)).toContain('https://stats.ficor.net');
});

test('extractInjectedOrigins 取 origin（不含路径），并去重', () => {
  const html = [
    '<script src="https://cdn.example.com/a.js"></script>',
    '<script src="https://cdn.example.com/b.js"></script>',
    '<link href="https://cdn.example.com/c.css" rel="stylesheet">',
  ].join('\n');
  const origins = extractInjectedOrigins(html);
  expect(origins).toEqual(['https://cdn.example.com']);
});

test('extractInjectedOrigins 支持协议相对 URL 与内联脚本里的 URL', () => {
  expect(extractInjectedOrigins('<script src="//stats.ficor.net/script.js"></script>'))
    .toContain('https://stats.ficor.net');
  expect(extractInjectedOrigins('<script>fetch("https://api.pixel.test/collect")</script>'))
    .toContain('https://api.pixel.test');
});

test('extractInjectedOrigins 忽略相对路径与非 http(s) 协议', () => {
  expect(extractInjectedOrigins('<script src="/local.js"></script>')).toEqual([]);
  expect(extractInjectedOrigins('<a href="mailto:a@b.test">x</a>')).toEqual([]);
  expect(extractInjectedOrigins('')).toEqual([]);
  expect(extractInjectedOrigins('   ')).toEqual([]);
});

test('注入的第三方 origin 会自动并进 script-src 与 connect-src', () => {
  const injected = buildContentSecurityPolicy(['https://pixel.example.com']);
  expect(directive(injected, 'script-src')).toContain('https://pixel.example.com');
  expect(directive(injected, 'connect-src')).toContain('https://pixel.example.com');
});

test('注入 origin 不重复出现在策略里（与静态白名单重叠时去重）', () => {
  const injected = buildContentSecurityPolicy(['https://stats.ficor.net', 'https://litezoom.dev']);
  const scriptSrc = directive(injected, 'script-src');
  expect(scriptSrc.split('https://stats.ficor.net').length - 1).toBe(1);
  expect(scriptSrc.split('https://litezoom.dev').length - 1).toBe(1);
});

test('仅地图页面追加 unsafe-eval（高德 DomRender 用 eval 构造，缺了就只剩坐标点）', () => {
  // 基础策略永远保持严格：其它页面不放开 eval。
  expect(directive(policy, 'script-src')).not.toContain("'unsafe-eval'");
  expect(cspForPathname(policy, '/')).toBe(policy);
  expect(cspForPathname(policy, '/archives')).not.toContain("'unsafe-eval'");

  for (const path of ['/footprints', '/footprints/', '/admin', '/admin/', '/admin/settings', '/footprints?x=1']) {
    const scoped = cspForPathname(policy, path);
    expect(directive(scoped, 'script-src')).toContain("'unsafe-eval'");
    // 只动 script-src，不动 script-src-attr，也不丢其它指令。
    expect(directive(scoped, 'script-src-attr')).toBe("'none'");
    expect(directive(scoped, 'connect-src')).toContain('https://webapi.amap.com');
    expect(directive(scoped, 'script-src')).toContain("'wasm-unsafe-eval'");
  }
  // 前缀匹配不能被 /footprints-extra 之类的路径骗过。
  expect(cspForPathname(policy, '/footprints-extra')).not.toContain("'unsafe-eval'");
});

test('策略带 report-uri，浏览器能自动上报违规', () => {
  expect(directive(policy, 'report-uri')).toBe('/api/v1/csp-report');
});

// ---- 上报端点的正文形状 ----
//
// 浏览器发的是 application/csp-report，正文把字段包在 `csp-report` 这一层：
//   {"csp-report":{"blocked-uri":"…","effective-directive":"…"}}
// 不解开这一层的话，每个字段都读成 undefined —— 日志里全是 unknown，
// 看上去像「没有违规」，其实是有违规但没读出来。

test('上报正文：csp-report 嵌套层与平铺形状都能读到字段', () => {
  const nested = JSON.parse('{"csp-report":{"blocked-uri":"https://x.test/a.js","effective-directive":"script-src-elem","disposition":"report","document-uri":"https://ficor.net/"}}');
  const inner = nested['csp-report'];
  expect(inner['blocked-uri']).toBe('https://x.test/a.js');
  expect(inner['effective-directive']).toBe('script-src-elem');

  const flat = JSON.parse('{"blocked-uri":"https://x.test/a.js","effective-directive":"script-src-elem"}');
  expect(flat['blocked-uri']).toBe('https://x.test/a.js');
});
