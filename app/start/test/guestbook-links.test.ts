import { expect, mock, test } from 'bun:test';

/**
 * 留言板与文章的回复通知链接。
 *
 * commentPagePath 现在读后台的「固定链接结构」option —— 同一个函数，
 * 结构不同就拼出不同的地址。所以这里把选项模块换掉，断言才是确定的：
 * 否则测试机装的是哪个结构就断言哪个，CI 与本地各说各话。
 *
 * （optionValue 的 mock 必须带上 invalidateOptionCache：被测代码链路上
 * 任何模块 import 它，少一个导出就是整文件 SyntaxError。）
 */
mock.module('../src/backend/db/options', () => ({
  optionValue: async (name: string, fallback = '') =>
    name === 'permalink_structure' ? '/archives/%display_id%' : fallback,
  invalidateOptionCache: () => {},
  saveOption: async () => {},
}));

const { commentPagePath } = await import('../src/backend/services/guestbook');

test('guestbook comment notifications return to the guestbook while post links follow the permalink structure', async () => {
  // 留言板不受固定链接结构影响
  expect(await commentPagePath({ type: 'guestbook', slug: 'utterlog-system-guestbook-thread' }, 42, 17))
    .toBe('/guestbook#comment-17');
  // 文章按后台的固定链接结构拼 —— 默认结构是 /posts/%postname%
  expect(await commentPagePath({ type: 'post', slug: 'hello', id: 3, display_id: 42 }, 3, 18))
    .toBe('/archives/42#comment-18');
});
