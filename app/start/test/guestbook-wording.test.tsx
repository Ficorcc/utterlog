import { describe, expect, test } from 'bun:test';
import { renderToString } from 'react-dom/server';

/**
 * 留言板的用词 —— 留言板页上写的东西叫「留言」，文章评论区叫「评论」。
 *
 * 之前留言板页整页都在说「留言板 / 33 条评论 / 发表评论 / 提交评论」，
 * 跟页面本身的性质拧着。共享的 CommentList / CommentForm 是文章评论区
 * 与留言板共用的，所以这里断言的是**渲染出来的 DOM**：留言板页渲染出来
 * 的是「留言」，而文章评论页仍然是「评论」—— 两边不能串味。
 */

/**
 * React 服务端渲染在相邻文本节点之间插 `<!-- -->` 分隔符
 * （「发表」+「留言」渲染成 `发表<!-- -->留言`），断言前先去掉。
 */
function plain(html: string): string {
  return html.replace(/<!-- -->/g, '');
}

describe('留言板用词', () => {
  test('山映的留言板页整页说「留言」，一句「评论」都不留', async () => {
    const GuestbookPage = (await import('../src/web/themes/ShanYing/GuestbookPage')).default;
    const html = plain(renderToString(<GuestbookPage postId={0} commentCount={33} />));

    // 页面标题
    expect(html).toContain('留言');
    expect(html).not.toContain('留言板');
    // 计数
    expect(html).toContain('条留言');
    expect(html).not.toContain('条评论');
    // 表单标题与提交按钮
    expect(html).toContain('发表留言');
    expect(html).toContain('提交留言');
    expect(html).not.toContain('发表评论');
    expect(html).not.toContain('提交评论');
  });

  test('蔚蓝的留言板页也整页说「留言」', async () => {
    const GuestbookPage = (await import('../src/web/themes/Azure/GuestbookPage')).default;
    const html = plain(renderToString(<GuestbookPage postId={0} commentCount={33} />));

    expect(html).not.toContain('留言板');
    expect(html).toContain('条留言');
    expect(html).toContain('发表留言');
    expect(html).toContain('提交留言');
    expect(html).not.toContain('条评论');
  });

  test('文章评论区不受影响，仍然说「评论」', async () => {
    const CommentList = (await import('../src/web/components/blog/CommentList')).default;
    const html = plain(renderToString(<CommentList postId={0} title="评论" />));

    expect(html).toContain('条评论');
    expect(html).toContain('发表评论');
    expect(html).toContain('提交评论');
    expect(html).not.toContain('发表留言');
    expect(html).not.toContain('提交留言');
  });
});
