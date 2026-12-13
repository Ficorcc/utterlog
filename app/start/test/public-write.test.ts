import { expect, test } from 'bun:test';
import { applyForLink, editVisitorComment, PublicWriteError } from '../src/backend/services/public-write';

/**
 * 友链申请是匿名接口：提交进来的 url / rss_url / logo / avatar 会原样落库，
 * 再被后台与前台渲染成 <a href> 和 <img src>。
 *
 * 所以入库前必须挡住非 http/https 的协议 —— zod 的 .url() 只判格式不判协议，
 * javascript: / data: / vbscript: 全都放行。
 *
 * 这些用例都只喂非法值：校验不通过时会在碰数据库之前就抛 PublicWriteError。
 */

test('link applications reject invalid URLs before database access', async () => {
  expect(applyForLink({ name: 'Example', url: 'not-a-url' })).rejects.toBeInstanceOf(PublicWriteError);
});

test('visitor comment edits reject invalid IDs before database access', async () => {
  expect(editVisitorComment(0, { content: 'valid comment', visitor_id: 'visitor' })).rejects.toBeInstanceOf(PublicWriteError);
});

test('link applications reject non-http schemes in url', async () => {
  const dangerous = [
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'ftp://example.com/x',
    'file:///etc/passwd',
  ];
  for (const url of dangerous) {
    expect(applyForLink({ name: 'Example', url })).rejects.toBeInstanceOf(PublicWriteError);
  }
});

test('link applications reject non-http schemes in logo and avatar', async () => {
  // logo / avatar 以前连 URL 格式都不要求（只有 .max(500)），任何字符串都能进来
  expect(applyForLink({ name: 'Example', url: 'https://example.com', logo: 'javascript:alert(1)' }))
    .rejects.toBeInstanceOf(PublicWriteError);
  expect(applyForLink({ name: 'Example', url: 'https://example.com', avatar: 'data:text/html,<script>alert(1)</script>' }))
    .rejects.toBeInstanceOf(PublicWriteError);
  expect(applyForLink({ name: 'Example', url: 'https://example.com', logo: 'not-a-url' }))
    .rejects.toBeInstanceOf(PublicWriteError);
});

test('link applications reject non-http schemes in rss_url', async () => {
  expect(applyForLink({ name: 'Example', url: 'https://example.com', rss_url: 'javascript:alert(1)' }))
    .rejects.toBeInstanceOf(PublicWriteError);
  expect(applyForLink({ name: 'Example', url: 'https://example.com', rss_url: 'data:text/html,x' }))
    .rejects.toBeInstanceOf(PublicWriteError);
});

test('link applications reject scheme-less urls', async () => {
  // zod 的 .url() 以前就拒绝没有协议的地址，所以这不是新限制
  expect(applyForLink({ name: 'Example', url: 'example.com' })).rejects.toBeInstanceOf(PublicWriteError);
});
