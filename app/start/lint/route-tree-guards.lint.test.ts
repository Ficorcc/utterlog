import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BLOG_THEME_NAMES } from '../../shared/blog-theme';

/**
 * 静态守卫：路由拓扑与主题目录结构。
 *
 * 这些断言看的是「生成产物里有没有这条路由」「目录结构对不对」—— 天然是
 * 静态检查，属于 lint 而不是测试。跑法：bun run test:lint。
 */

const REPO_ROOT = resolve(import.meta.dir, '..', '..', '..');
const THEMES_DIR = join(REPO_ROOT, 'app/start/src/web/themes');
const PUBLIC_DIR = join(REPO_ROOT, 'app/start/src/web/public/themes');

function themeDirs(dir: string) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_'))
    .map((entry) => entry.name);
}

describe('主题目录与注册表一致', () => {
  /**
   * 主题目录与主题注册表必须一一对应。
   *
   * 背景（2026-12-12 删除六套内置主题）：
   *   内置主题的源码在 app/start/src/web/themes/<T>/，注册表在
   *   app/shared/blog-theme.ts 的 BLOG_THEME_NAMES。两边不同步会有两种坏结果：
   *   · 目录在、注册表没有 → 主题存在但切换不了（前台回落到默认主题）
   *   · 注册表有、目录没了 → 切过去渲染出一页空白
   *
   *   另外 `_` 开头的是共享基线目录（_base/），不是主题 —— 后台的主题列表按目录
   *   枚举，曾经把 _base 也当成一个可切换主题列出来，列表里凭空多一张卡。
   */
  test('themes/ 下的每个主题都在注册表里', () => {
    expect(themeDirs(THEMES_DIR).sort()).toEqual([...BLOG_THEME_NAMES].sort());
  });

  test('注册表里的每个主题都有源码目录与 public 产物', () => {
    for (const theme of BLOG_THEME_NAMES) {
      expect(existsSync(join(THEMES_DIR, theme))).toBe(true);
      expect(existsSync(join(PUBLIC_DIR, theme, 'styles.css'))).toBe(true);
      expect(existsSync(join(PUBLIC_DIR, theme, 'theme.json'))).toBe(true);
    }
  });

  test('public 产物与注册表也一致（不会残留已删主题的样式）', () => {
    expect(themeDirs(PUBLIC_DIR).sort()).toEqual([...BLOG_THEME_NAMES].sort());
  });
});

describe('TanStack Start 的公开路由拓扑', () => {
  const publicRoutes = [
    '/',
    '/about',
    '/albums',
    '/archives',
    '/books',
    '/categories',
    '/categories/$slug',
    '/date/$year',
    '/date/$year/$month',
    '/date/$year/$month/$day',
    '/feeds',
    '/films',
    '/films/$slug',
    '/footprints',
    '/games',
    '/guestbook',
    '/links',
    '/moments',
    '/movies',
    '/music',
    '/page/$num',
    '/posts/$slug',
    '/search',
    '/tags',
    '/tags/$slug',
  ];

  test('每一个公开页面都在生成的路由树里', () => {
    const source = readFileSync(join(REPO_ROOT, 'app/start/src/routeTree.gen.ts'), 'utf8');
    for (const path of publicRoutes) {
      expect(source).toContain(`'${path}'`);
    }
  });

  test('通配路由留给配置出来的永久链接', () => {
    const source = readFileSync(join(REPO_ROOT, 'app/start/src/routes/$.tsx'), 'utf8');
    expect(source).toContain("kind: 'permalink'");
    expect(source).not.toContain('loadStartLegacyRoute');
  });
});
