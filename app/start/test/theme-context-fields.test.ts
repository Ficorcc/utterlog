import { describe, expect, test } from 'bun:test';
import {
  pickThemeMetas,
  pickThemeOptions,
  THEME_CATEGORY_FIELDS,
  THEME_OPTION_KEYS,
  THEME_OPTION_PREFIXES,
  THEME_TAG_FIELDS,
} from '../src/backend/theme-context-fields';

/**
 * 主题上下文注入的字段白名单。
 *
 * 背景：主题上下文曾整份序列化进 SSR 注水载荷 —— options 是整表 201 键，
 * tags 是 248 行 × 18 列。实测 /archives 首屏 233KB 里，主题上下文占了 103KB。
 *
 * 白名单按「前台代码真实引用」生成。这里断言的是**筛选函数的结果**：
 * 白名单里的键留下，白名单外的键（正文、密钥、同步来源标识）被抹掉。
 * 「白名单与前台真实引用是否还对得上」由静态守卫（app/start/lint）盯住。
 */

describe('option 白名单', () => {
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
});
