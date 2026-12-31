import { describe, expect, test } from 'bun:test';
import { parseTarget } from '../src/routes/go';

/**
 * /go 跳转页的目标解析。
 *
 * 线上真实出过的事：访客评论里的网址没写协议头（imjiayin.com），
 * /go?url=imjiayin.com 以前用 new URL() 直接抛错 → 页面只显示
 * 「缺少有效的跳转地址」。现在先按 normalizeHttpUrl 补上 https:// 再解析。
 */
describe('/go 跳转目标解析', () => {
  test('没写协议头的域名补上 https:// 后能解析', () => {
    expect(parseTarget('imjiayin.com')?.href).toBe('https://imjiayin.com/');
    expect(parseTarget('www.jiemin.com')?.href).toBe('https://www.jiemin.com/');
  });

  test('已经带 http(s):// 的照常解析', () => {
    expect(parseTarget('https://example.com/a?b=1')?.href).toBe('https://example.com/a?b=1');
    expect(parseTarget('http://example.com/')?.href).toBe('http://example.com/');
  });

  test('危险协议、站内相对路径、空值都返回 null', () => {
    expect(parseTarget('javascript:alert(1)')).toBeNull();
    expect(parseTarget('/admin/imjiayin.com')).toBeNull();
    expect(parseTarget('')).toBeNull();
  });
});
