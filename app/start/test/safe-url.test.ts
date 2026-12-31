import { describe, expect, test } from 'bun:test';
import { isSafeHttpUrl, normalizeHttpUrl, safeHttpUrl, safeImageUrl } from '../../shared/safe-url';

/**
 * 链接协议白名单。
 *
 * 这是友链申请那个 P0 的地基：zod 的 .url() 只判「是不是合法 URL」，
 * 不判协议，javascript: / data: / vbscript: 全能过。落库之后它们会被
 * 渲染成 <a href>，点一下就在当前站点的 origin 上执行脚本。
 */
describe('链接协议白名单', () => {
  test('只收 http/https', () => {
    expect(isSafeHttpUrl('https://example.com')).toBe(true);
    expect(isSafeHttpUrl('http://example.com')).toBe(true);
    expect(isSafeHttpUrl('http://example.com/path?a=1#b')).toBe(true);
  });

  test('危险协议一律拒绝', () => {
    const dangerous = [
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'data:image/svg+xml,<svg onload=alert(1)>',
      'vbscript:msgbox(1)',
      'ftp://example.com/x',
      'file:///etc/passwd',
      'blob:https://example.com/abc',
    ];
    for (const value of dangerous) {
      expect(isSafeHttpUrl(value)).toBe(false);
    }
  });

  test('带空白与控制字符的协议不认 —— 浏览器会忽略它们，不能跟着一起忽略', () => {
    expect(isSafeHttpUrl('java\tscript:alert(1)')).toBe(false);
    expect(isSafeHttpUrl('java\nscript:alert(1)')).toBe(false);
    expect(isSafeHttpUrl(' javascript:alert(1)')).toBe(false);
  });

  test('不是绝对地址的收下', () => {
    expect(isSafeHttpUrl('example.com')).toBe(false);
    expect(isSafeHttpUrl('/relative/path')).toBe(false);
    expect(isSafeHttpUrl('')).toBe(false);
    expect(isSafeHttpUrl(null)).toBe(false);
    expect(isSafeHttpUrl(undefined)).toBe(false);
  });

  test('带用户名密码的地址不收 —— 点开会变成钓鱼提示', () => {
    expect(isSafeHttpUrl('https://user:pass@example.com')).toBe(false);
  });

  test('规范化后保留 query 与 hash（友链地址常常带参数）', () => {
    expect(safeHttpUrl('https://example.com/a?b=1#c')).toBe('https://example.com/a?b=1#c');
  });

  test('图片地址额外允许站内根路径', () => {
    // 服务端抓回来的友链图标就是这种站内相对路径
    expect(safeImageUrl('/uploads/link-icons/example.com.webp')).toBe('/uploads/link-icons/example.com.webp');
    expect(safeImageUrl('https://cdn.example.com/a.png')).toBe('https://cdn.example.com/a.png');
  });

  test('站内路径不许是协议相对，也不许带反斜杠', () => {
    // //evil.com 是协议相对地址；/\evil.com 里的反斜杠会被浏览器当成分隔符，
    // 实际等于 //evil.com —— 两者都会把请求送到别的主机。
    expect(safeImageUrl('//evil.example.com/a.png')).toBe('');
    expect(safeImageUrl('/\\evil.example.com/a.png')).toBe('');
  });

  test('图片地址同样拒绝危险协议', () => {
    expect(safeImageUrl('javascript:alert(1)')).toBe('');
    expect(safeImageUrl('data:image/svg+xml,<svg onload=alert(1)>')).toBe('');
  });
});

/**
 * 访客填的网址（评论 / 留言的「网站」一栏）归一化。
 *
 * 线上真实出过的事：访客只写 imjiayin.com，库里就存 imjiayin.com，
 * 后台评论列表把它当 href 渲染成相对地址 → https://ficor.net/admin/imjiayin.com；
 * 前台走 /go?url=imjiayin.com 也解析不了。
 */
describe('访客网址归一化', () => {
  test('没有协议头的域名补上 https://', () => {
    expect(normalizeHttpUrl('imjiayin.com')).toBe('https://imjiayin.com');
    expect(normalizeHttpUrl('www.jiemin.com')).toBe('https://www.jiemin.com');
    expect(normalizeHttpUrl('  example.com/path?x=1  ')).toBe('https://example.com/path?x=1');
    expect(normalizeHttpUrl('example.com:8080/x')).toBe('https://example.com:8080/x');
  });

  test('已经带 http(s):// 的原样保留（不替它改写成别的形式）', () => {
    expect(normalizeHttpUrl('https://example.com')).toBe('https://example.com');
    expect(normalizeHttpUrl('http://example.com/a?b=1#c')).toBe('http://example.com/a?b=1#c');
    expect(normalizeHttpUrl('HTTPS://Example.com/')).toBe('HTTPS://Example.com/');
  });

  test('有其它协议头的一律拒绝，不替它补 https 变成可点链接', () => {
    expect(normalizeHttpUrl('javascript:alert(1)')).toBe('');
    expect(normalizeHttpUrl('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(normalizeHttpUrl('ftp://example.com')).toBe('');
    expect(normalizeHttpUrl('mailto:me@example.com')).toBe('');
  });

  test('站内相对路径不算「评论者的网站」；空值与乱填的返回空串', () => {
    expect(normalizeHttpUrl('/admin/imjiayin.com')).toBe('');
    expect(normalizeHttpUrl('//evil.example.com')).toBe('');
    expect(normalizeHttpUrl('')).toBe('');
    expect(normalizeHttpUrl(null)).toBe('');
    expect(normalizeHttpUrl(undefined)).toBe('');
    expect(normalizeHttpUrl('has space.com')).toBe('');
    expect(normalizeHttpUrl('https://user:pass@example.com')).toBe('');
  });
});
