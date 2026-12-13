import { describe, expect, test } from 'bun:test';
import { isSafeHttpUrl, safeHttpUrl, safeImageUrl } from '../../shared/safe-url';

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
