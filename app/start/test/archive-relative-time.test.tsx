import { describe, expect, mock, test } from 'bun:test';
import { renderToString } from 'react-dom/server';
import { fileURLToPath } from 'node:url';

/**
 * 归档页的相对时间 + 死代码清理。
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

const ARCHIVE_PAGE = new URL('../src/web/components/blog/defaults/DefaultArchivePage.tsx', import.meta.url);

describe('归档页的相对时间', () => {
  test('「最新文章」那一行用共享实现算出相对时间', async () => {
    const ArchivePage = (await import('../src/web/components/blog/defaults/DefaultArchivePage')).default;
    const hourAgo = Date.now() - 3 * 3_600_000;
    const html = renderToString(
      <ArchivePage
        posts={[{ id: 1, title: '文章', published_at: hourAgo, categories: [{ id: 1 }] }]}
        categories={[{ id: 1, name: '分类', slug: 'c', count: 1 }]}
        tags={[]}
        stats={{ post_count: 1, days: 1, word_count: 10, comment_count: 0, heatmap: [] }}
        timeZone="Asia/Shanghai"
      />,
    );
    expect(html).toContain('3 小时前');
  });

  test('相对时间是渲染期算的，所以必须挂 suppressHydrationWarning', async () => {
    // React 不把 suppressHydrationWarning 序列化进 HTML（它只影响水合
    // 比对行为），DOM 上看不到 —— 只能确认这个属性确实写在相对时间
    // 那一行的元素上。
    const source = await Bun.file(ARCHIVE_PAGE).text();
    const line = source.split('\n').find((text) => text.includes('formatRelativeTime(postDateInput(latest))'));
    expect(line).toBeDefined();
    expect(line).toContain('suppressHydrationWarning');
  });
});

describe('死代码已清理', () => {
  const removed = [
    'src/web/components/blog/classic/PostNavigation.tsx',
    'src/web/components/blog/classic/TableOfContents.tsx',
    'src/web/components/blog/Avatar.tsx',
    'src/web/components/blog/useReaderScrollReveal.ts',
    'src/lib/use-mini-music.ts',
    'src/lib/blog-api.ts',
  ];

  test('那六个文件已经不在仓库里', async () => {
    for (const rel of removed) {
      const file = Bun.file(new URL(`../${rel}`, import.meta.url));
      expect(await file.exists()).toBe(false);
    }
  });

  test('没有任何源码再引用它们', async () => {
    const srcDir = fileURLToPath(new URL('../src', import.meta.url));
    const glob = new Bun.Glob('**/*.{ts,tsx}');
    const offenders: string[] = [];
    for await (const path of glob.scan({ cwd: srcDir, absolute: true })) {
      const text = await Bun.file(path).text();
      for (const needle of ['classic/PostNavigation', 'classic/TableOfContents', 'blog/Avatar', 'useReaderScrollReveal', 'use-mini-music', 'blog-api']) {
        if (text.includes(needle)) offenders.push(`${path} → ${needle}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
