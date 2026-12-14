import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  THEME_OPTION_KEYS,
  THEME_OPTION_PREFIXES,
} from '../src/backend/theme-context-fields';

/**
 * 静态守卫：主题上下文的 option 白名单与前台真实引用是否还对得上。
 *
 * 背景：主题上下文曾整份序列化进 SSR 注水载荷 —— options 是整表 201 键。
 * 白名单按「前台代码真实引用」生成，所以它会随前台改动漂移：前台新读一个
 * option 键而白名单没跟上，那个功能会静默失效（拿到 undefined）；白名单多留
 * 一个键，注水载荷又会胖一圈。
 *
 * 这只能靠扫源码发现，属于 lint。跑法：bun run test:lint。
 */

const repoRoot = join(import.meta.dir, '..', '..', '..');
const startRoot = join(import.meta.dir, '..', 'src');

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
  const shared = join(repoRoot, 'app/shared');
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
    const relative = file.slice(startRoot.length + 1);
    for (const ignored of NOT_SITE_OPTIONS[relative] || []) keys.delete(ignored);
    result.set(relative, keys);
  }
  return result;
}

/** 前台通过常量引用的 option 键（源码里不是字面量，扫不出来）。 */
const CONSTANT_KEYS = ['shanying_hero_social_links', 'shanying_discover_links'];

describe('option 白名单与前台引用对得上', () => {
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
});
