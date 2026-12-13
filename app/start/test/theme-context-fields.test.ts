import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  pickThemeMetas,
  pickThemeOptions,
  THEME_CATEGORY_FIELDS,
  THEME_OPTION_KEYS,
  THEME_OPTION_PREFIXES,
  THEME_TAG_FIELDS,
} from '../src/backend/theme-context-fields';

/**
 * 这一组用例锁住「主题上下文注入」的字段白名单。
 *
 * 背景：主题上下文曾整份序列化进 SSR 注水载荷 —— options 是整表 201 键，
 * tags 是 248 行 × 18 列。实测 /archives 首屏 233KB 里，主题上下文占了 103KB。
 *
 * 白名单按「前台代码真实引用」生成。这组用例做两件事：
 *   1. 扫前台源码，把每一处真实读取的 option 键捞出来，断言它们都在白名单里
 *      （漏一个 = 前台某个功能静默失效）；
 *   2. 反向断言白名单里没有多余键（多一个 = 白名单在腐化）。
 */

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const startRoot = fileURLToPath(new URL('../src/', import.meta.url));

/** 前台用到的 option 变量名。 */
const OPTION_VARS = ['ctx\\?*\\.options', 'options', 'mergedOptions', 'initialOptions'];

/**
 * 名字叫 options 但**不是**站点配置的局部变量。
 * 登录页的 options 是 WebAuthn 的 PublicKeyCredentialRequestOptions。
 */
const NOT_SITE_OPTIONS: Record<string, string[]> = {
  'web/components/pages/login/LoginPage.tsx': ['challenge', 'allow', 'allowCredentials'],
};

function collectSourceFiles(dir: string): string[] {
  const files: string[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(current)) {
      const path = join(current, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(entry)) files.push(path);
    }
  };
  walk(join(startRoot, dir));
  return files;
}

function scanOptionKeys(): Map<string, Set<string>> {
  const roots = [
    ...collectSourceFiles('web/'),
    ...collectSourceFiles('components/'),
    ...collectSourceFiles('routes/'),
  ];
  const shared = join(repoRoot, 'shared');
  for (const entry of readdirSync(shared)) {
    if (/\.ts$/.test(entry)) roots.push(join(shared, entry));
  }

  const result = new Map<string, Set<string>>();
  for (const file of roots) {
    const source = readFileSync(file, 'utf8');
    const keys = new Set<string>();
    for (const variable of OPTION_VARS) {
      const dotted = new RegExp(`\\b(?:${variable})\\??\\.([a-z][a-z0-9_]*)`, 'g');
      for (const match of source.matchAll(dotted)) keys.add(match[1]);
      const bracketed = new RegExp(`\\b(?:${variable})\\??\\[['"\`]([a-z][a-z0-9_]*)['"\`]\\]`, 'g');
      for (const match of source.matchAll(bracketed)) keys.add(match[1]);
    }
    if (!keys.size) continue;
    const relative = file.replace(join(startRoot, ''), '');
    for (const ignored of NOT_SITE_OPTIONS[relative] || []) keys.delete(ignored);
    result.set(relative, keys);
  }
  return result;
}

/** 前台通过常量引用的 option 键（源码里不是字面量，扫不出来）。 */
const CONSTANT_KEYS = ['shanying_hero_social_links', 'shanying_discover_links'];

describe('option 白名单', () => {
  const scanned = scanOptionKeys();
  const readKeys = new Set<string>();
  for (const keys of scanned.values()) for (const key of keys) readKeys.add(key);

  test('前台读到的每个 option 键都在白名单里', () => {
    const missing: string[] = [];
    for (const key of readKeys) {
      const covered =
        THEME_OPTION_KEYS.includes(key) || THEME_OPTION_PREFIXES.some((prefix) => key.startsWith(prefix));
      if (!covered) missing.push(key);
    }
    expect(missing).toEqual([]);
  });

  test('白名单里没有前台读不到的键', () => {
    const redundant = THEME_OPTION_KEYS.filter(
      (key) => !readKeys.has(key) && !CONSTANT_KEYS.includes(key),
    );
    expect(redundant).toEqual([]);
  });

  test('运行时算出来的键族按前缀放行', () => {
    // 社交链接的扁平键由 social_links 在服务端派生，插件设置项由插件名拼出，
    // 两者都是运行时算的，静态白名单列不出来，只能按前缀放行。
    expect(THEME_OPTION_PREFIXES).toContain('social_');
    expect(THEME_OPTION_PREFIXES).toContain('plugin_');
  });

  test('菜单的原始 JSON 不再进上下文', () => {
    // 菜单在服务端已经解析进 ctx.menus，原始 JSON 留在 ctx.options 里只是重复一份。
    expect(THEME_OPTION_KEYS.some((key) => key.startsWith('menu_'))).toBe(false);
  });

  test('后台与机器人专用键不在白名单里', () => {
    for (const key of ['ai_system_prompt', 'backup_schedule', 'smtp_host', 'telegram_bot_token']) {
      expect(THEME_OPTION_KEYS).not.toContain(key);
    }
  });

  test('pickThemeOptions 只留下白名单里的键', () => {
    const picked = pickThemeOptions({
      permalink_structure: '/posts/%postname%',
      ai_system_prompt: '你是助手',
      menu_header: '[]',
      social_github: 'https://github.com/x',
      plugin_analytics_tracking_id: 'G-1',
      telegram_bot_token: 'x',
    });
    expect(picked).toEqual({
      permalink_structure: '/posts/%postname%',
      social_github: 'https://github.com/x',
      plugin_analytics_tracking_id: 'G-1',
    });
  });

  test('装配点下发的是筛过的 options，而不是整表', () => {
    const source = readFileSync(new URL('../src/server/theme.ts', import.meta.url), 'utf8');
    expect(source).toContain('options: pickThemeOptions(opts)');
    expect(source).not.toContain('options: opts,');
  });
});

describe('meta 的列白名单', () => {
  test('分类只下发前端会读的几列', () => {
    expect(THEME_CATEGORY_FIELDS).toEqual([
      'id', 'name', 'slug', 'icon', 'count', 'description', 'seo_keywords',
    ]);
    // 归档页卡片要显示描述，所以 description 必须留着。
    expect(THEME_CATEGORY_FIELDS).toContain('description');
  });

  test('标签只下发名称与数量', () => {
    expect(THEME_TAG_FIELDS).toEqual(['id', 'name', 'slug', 'count']);
  });

  test('不下发重量级与用不到的列', () => {
    for (const field of ['source_site_uuid', 'source_type', 'source_id', 'seo_title', 'seo_description']) {
      expect(THEME_CATEGORY_FIELDS).not.toContain(field);
      expect(THEME_TAG_FIELDS).not.toContain(field);
    }
  });

  test('pickThemeMetas 逐行裁剪', () => {
    const rows = [{ id: 1, name: 'A', slug: 'a', type: 'tag', count: 3, seo_title: 'x' }];
    expect(pickThemeMetas(rows, THEME_TAG_FIELDS)).toEqual([
      { id: 1, name: 'A', slug: 'a', count: 3 },
    ]);
  });

  test('取数侧只查白名单里的列', () => {
    const source = readFileSync(new URL('../src/backend/public-read.ts', import.meta.url), 'utf8');
    expect(source).toContain('listMetas(type: MetaType, includeEmpty = false, fields?: readonly string[])');
    expect(source).toContain('select ${columns} from ${table(\'metas\')} m');
  });
});
