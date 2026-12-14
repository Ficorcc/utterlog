import { describe, expect, mock, test } from 'bun:test';
import { renderToString } from 'react-dom/server';

/**
 * 归档页的相对时间。
 *
 * 归档页那条「最新文章 · N 小时前」是在渲染那一刻算的，SSR 与客户端
 * 水合差几秒就可能跨桶（「59 分钟前」→「1 小时前」）。这类文本必须由
 * 共享的相对时间实现算，并且带上 suppressHydrationWarning 让 React
 * 跳过比对 —— 否则整棵树会被判成水合失败。
 */

// 归档页里的文章链接走内部路由，渲染时用普通 <a> 替身就够。
const actual = await import('@tanstack/react-router');
mock.module('@tanstack/react-router', () => ({
  ...actual,
  Link: ({ to, children }: any) => <a href={typeof to === 'string' ? to : '#'}>{children}</a>,
  useRouterState: () => false,
}));

const ArchivePage = (await import('../src/web/components/blog/defaults/DefaultArchivePage')).default;

const HOUR = 3_600_000;

function pageProps() {
  return {
    posts: [{ id: 1, title: '文章', published_at: Date.now() - 3 * HOUR, categories: [{ id: 1 }] }],
    categories: [{ id: 1, name: '分类', slug: 'c', count: 1 }],
    tags: [],
    stats: { post_count: 1, days: 1, word_count: 10, comment_count: 0, heatmap: [] },
    timeZone: 'Asia/Shanghai',
  } as any;
}

/**
 * 收集组件返回的元素树。
 *
 * 归档页没有 hook，可以直接调用，拿到它渲染出来的元素树 —— 这样就能检查
 * 某个元素**实际带的属性**，而不是去源码里找那一行。
 */
function collectElements(node: any, out: any[] = []): any[] {
  if (node === null || node === undefined || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) collectElements(child, out);
    return out;
  }
  if (node.props) {
    out.push(node);
    collectElements(node.props.children, out);
  }
  return out;
}

describe('归档页的相对时间', () => {
  test('「最新文章」那一行用共享实现算出相对时间', async () => {
    const html = renderToString(<ArchivePage {...pageProps()} />);
    expect(html).toContain('3 小时前');
  });

  test('相对时间是渲染期算的，所以必须挂 suppressHydrationWarning', async () => {
    // React 不把 suppressHydrationWarning 序列化进 HTML（它只影响水合
    // 比对行为），DOM 上看不到 —— 但元素上确实带着这个属性。
    const tree = collectElements(ArchivePage(pageProps()));
    const relativeTimes = tree.filter((element) =>
      typeof element.props.children === 'string' && element.props.children.includes('小时前'));
    expect(relativeTimes.length).toBeGreaterThan(0);
    for (const element of relativeTimes) {
      expect(element.props.suppressHydrationWarning).toBe(true);
    }
  });
});
