import { describe, expect, test } from 'bun:test';
import { acceptPrefersHtml } from '../src/backend/routes/content';

/**
 * /feed 与 /atom.xml 同时承担两种内容：
 *   · 浏览器打开 → HTML 预览页（主题风格的文章列表）
 *   · RSS 阅读器 → XML 本体
 *
 * 2026-12-03 回归：原来用 `accept.includes('text/html')` 判断，FreshRSS 这类
 * 阅读器的默认 Accept 里带了 `text/html;q=0.7`（明明排在 RSS 之后），我们却
 * 直接回了 HTML 预览页，导致 FreshRSS 报
 * 「A feed could not be found at `https://ficor.net/feed`; the status code is
 * 200 and content-type is text/html; charset=utf-8」。
 *
 * 现在按 q 值比：text/html 的 q 不高于任何 XML 类型时，一律给 XML 本体。
 */

// FreshRSS / SimplePie 的默认 Accept 头（SimplePie::DEFAULT_HTTP_ACCEPT_HEADER）
const FRESHRSS_ACCEPT =
  'application/atom+xml, application/rss+xml, application/rdf+xml;q=0.9, application/xml;q=0.8, text/xml;q=0.8, text/html;q=0.7, unknown/unknown;q=0.1, application/unknown;q=0.1, */*;q=0.1';

// 浏览器（Chrome / Firefox / Safari 常见形态）
const BROWSER_ACCEPT =
  'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8';

describe('feed Accept 协商', () => {
  test('阅读器的 Accept（含 text/html;q=0.7）要拿到 XML 本体', () => {
    expect(acceptPrefersHtml(FRESHRSS_ACCEPT)).toBe(false);
  });

  test('浏览器 Accept 要拿到 HTML 预览页', () => {
    expect(acceptPrefersHtml(BROWSER_ACCEPT)).toBe(true);
  });

  test('纯 Feed 类型与通配 Accept 都给 XML 本体', () => {
    expect(acceptPrefersHtml('application/rss+xml, application/atom+xml, application/xml;q=0.9, */*;q=0.8')).toBe(false);
    expect(acceptPrefersHtml('*/*')).toBe(false);
    expect(acceptPrefersHtml('')).toBe(false);
    expect(acceptPrefersHtml('application/xml')).toBe(false);
  });

  test('只声明 text/html 时给预览页', () => {
    expect(acceptPrefersHtml('text/html')).toBe(true);
    expect(acceptPrefersHtml('text/html, */*')).toBe(true);
  });

  test('XML 的 q 更高或相等时不返回预览页', () => {
    // text/html 与 rss+xml 同权重 → 仍以 Feed 为准，避免再被阅读器判成 HTML
    expect(acceptPrefersHtml('application/rss+xml;q=1, text/html;q=1')).toBe(false);
    expect(acceptPrefersHtml('application/rss+xml;q=0.9, text/html;q=0.7')).toBe(false);
  });
});
