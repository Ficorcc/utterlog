import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BLOG_THEME_NAMES } from '../../shared/blog-theme';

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

const __dirname = resolve(fileURLToPath(import.meta.url), '..');
const REPO_ROOT = resolve(__dirname, '..', '..', '..');
const THEMES_DIR = join(REPO_ROOT, 'app/start/src/web/themes');
const PUBLIC_DIR = join(REPO_ROOT, 'app/start/src/web/public/themes');

function themeDirs(dir: string) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_'))
    .map((entry) => entry.name);
}

describe('主题目录与注册表一致', () => {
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

  test('后台主题列表把 `_` 前缀的基线目录排除在外', () => {
    const src = readFileSync(join(REPO_ROOT, 'app/start/src/backend/routes/extensions.ts'), 'utf8');
    // 两个 list 函数都要过滤：内置目录与运行时上传目录都会枚举子目录
    const filters = src.match(/entry\.isDirectory\(\) && !entry\.name\.startsWith\('_'\)/g) || [];
    expect(filters.length).toBeGreaterThanOrEqual(2);
  });
});
