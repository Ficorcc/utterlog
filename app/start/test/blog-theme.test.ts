import { describe, expect, test } from 'bun:test';
import {
  BLOG_THEME_NAMES,
  normalizeThemeName,
  resolveBlogTheme,
} from '../../shared/blog-theme';

describe('built-in blog themes', () => {
  test('keeps every shipped theme selectable', () => {
    expect(BLOG_THEME_NAMES).toEqual(['Azure', 'ShanYing']);
    for (const theme of BLOG_THEME_NAMES) expect(normalizeThemeName(theme)).toBe(theme);
  });

  test('已删除的主题不再可选，回落到默认主题', () => {
    // 这六个内置主题已从仓库里移除。名字还在访客的 localStorage 或旧站点的
    // options 里时，必须安静地回落到默认主题，而不是渲染出一个空壳。
    for (const removed of ['Aurelia', 'Ember', 'Glaze', 'Renascent', 'Robes', 'Whono']) {
      expect(normalizeThemeName(removed)).toBe('Azure');
    }
  });

  test('retains the Chred compatibility mapping and safe fallback', () => {
    expect(resolveBlogTheme('Chred')).toMatchObject({ theme: 'Azure', accent: 'red' });
    expect(normalizeThemeName('unknown-theme')).toBe('Azure');
  });
});
