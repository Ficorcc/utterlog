import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * 静态守卫：已经删掉的东西不许悄悄回来。
 *
 * 这些断言看的是「文件在不在」「源码里还有没有引用」—— 没有运行时行为可断言，
 * 所以它们属于 lint 而不是测试。跑法：bun run test:lint。
 */

const START_SRC = resolve(import.meta.dir, '..', 'src');
const REPO_ROOT = resolve(START_SRC, '..', '..', '..');

function walk(dir: string, out: string[] = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(ts|tsx)$/.test(path)) out.push(path);
  }
  return out;
}

describe('文章页不再挂载读者聊天', () => {
  test('主题组件里没有 AIReaderChat 与它的 store', async () => {
    const files = new Bun.Glob('app/start/src/web/themes/**/*.tsx');
    for await (const path of files.scan(REPO_ROOT)) {
      const source = await Bun.file(path).text();
      expect(source).not.toContain('AIReaderChat');
      expect(source).not.toContain('useReaderChatStore');
    }
  });

  test('读者聊天接口与后台开关已经一起删掉，评论区保留', async () => {
    const route = await Bun.file(join(START_SRC, 'routes/api/v1/ai/$action.ts')).text();
    expect(route).not.toContain('reader-chat');
    const settings = await Bun.file(join(REPO_ROOT, 'app/admin/src/pages/AiSettings.tsx')).text();
    expect(settings).not.toContain('ai_reader_chat_enabled');
    // 夹具主题改为当前启用的 ShanYing（原 Utterlog 主题已下线）
    const article = await Bun.file(join(START_SRC, 'web/themes/ShanYing/PostPage.tsx')).text();
    expect(article).toContain('<CommentList postId={post?.id}');
  });
});

describe('死代码清理', () => {
  const removed = [
    'web/components/blog/classic/PostNavigation.tsx',
    'web/components/blog/classic/TableOfContents.tsx',
    'web/components/blog/Avatar.tsx',
    'web/components/blog/useReaderScrollReveal.tsx',
    'lib/use-mini-music.ts',
    'lib/blog-api.ts',
  ];

  test('那六个文件已经不在仓库里', () => {
    for (const rel of removed) {
      expect(existsSync(join(START_SRC, rel))).toBe(false);
    }
  });

  test('没有任何源码再引用它们', async () => {
    const files = walk(START_SRC);
    const offenders: string[] = [];
    for (const path of files) {
      const text = await Bun.file(path).text();
      for (const needle of [
        'classic/PostNavigation', 'classic/TableOfContents', 'blog/Avatar',
        'useReaderScrollReveal', 'use-mini-music', 'blog-api',
      ]) {
        if (text.includes(needle)) offenders.push(`${path} → ${needle}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
