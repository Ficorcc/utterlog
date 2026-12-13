import { describe, expect, test } from 'bun:test';
import type { ThemeContextData } from '../src/web/lib/theme-context';
import { getAvailableThemes, getThemeManifest } from '../src/web/lib/theme';
import { startDocumentLinks } from '../../start/src/lib/document';

function context(themeName = 'Azure'): ThemeContextData {
  const manifest = getThemeManifest(themeName);
  return {
    site: { title: 'Site', subtitle: '', description: '', url: '', logo: '', darkLogo: '', favicon: '/site.ico' },
    owner: { nickname: '', bio: '', avatar: '', url: '', socials: {} },
    menus: {}, categories: [], tags: [],
    archiveStats: { post_count: 0, comment_count: 0, word_count: 0, days: 0, total_views: 0, heatmap: [] },
    locale: 'zh-CN', timeZone: 'Asia/Tashkent',
    theme: { name: themeName, accent: 'blue', manifest },
    options: {},
  };
}

describe('TanStack Start document assets', () => {
  test('loads shared fonts before the active theme stylesheet', () => {
    const azureVersion = getThemeManifest('Azure').version;
    const links = startDocumentLinks(context());
    const hrefs = links.map((link) => link.href);

    // 固定前缀：favicon → iOS 主屏图标 / PWA manifest
    // （iOS 主屏图标和 PWA manifest：固定路径，与 favicon 一同由后台上传生成）
    expect(hrefs.slice(0, 3)).toEqual([
      '/site.ico',
      '/apple-touch-icon.png',
      '/site.webmanifest',
    ]);

    // 本站图片 / 字体 CDN 要预连接
    expect(hrefs.some((href) => href.startsWith('https://img.ficor.net'))).toBe(true);

    // FontAwesome 的 @font-face 全是 font-display: block —— 字体到齐前图标
    // 完全不可见，到齐那一刻整批显形。四个实际用到的字族（solid 85 处 /
    // regular 111 处 / brands 22 处 / light 50 处）都要 preload，抢在
    // render-blocking 样式表（实测 1.3s 才齐）之前开始下。
    // 上游 v3.0.0 只预载 solid 与 light 两族，本站把 regular、brands 也
    // 补上了 —— 这里断言两边的并集。
    const fontPreloads = links
      .filter((link) => link.rel === 'preload' && link.as === 'font')
      .map((link) => link.href.split('/').pop());
    expect(fontPreloads).toContain('fa-solid-900.woff2');
    expect(fontPreloads).toContain('fa-light-300.woff2');
    expect(fontPreloads).toContain('fa-regular-400.woff2');
    expect(fontPreloads).toContain('fa-brands-400.woff2');

    // 下面三份原先是 globals.css 里的 `@import url(...)`：CSS @import 要等宿主
    // 样式表下载解析完才发起请求，等于给首屏多串一截关键路径；改由 <link> 与
    // 其它样式表并行发起后，必须出现在主题样式表之前。
    for (const file of ['fugaz-one.css', 'ubuntu.css', 'google-sans-code.css']) {
      expect(hrefs.some((href) => href.endsWith(`/${file}`))).toBe(true);
    }

    // 主题样式表排在最后，且带版本号（版本号跟 theme.json 走 ——
    // 写死的话每次改主题都要来同步这个数字）
    expect(hrefs[hrefs.length - 1]).toBe(`/themes/Azure/styles.css?v=${azureVersion}`);
  });

  test('ShanYing keeps the FontAwesome preloads and drops the unused latin webfonts', () => {
    const links = startDocumentLinks(context('ShanYing'));
    // FontAwesome 用 font-display:block —— 字体没到之前图标不可见。
    // 山映首屏实测用了 65 个图标（solid / regular / brands / light 四族），
    // 把 woff2 预加载删掉等于让首屏出现一批空白方块。
    const fonts = links.filter((link) => link.as === 'font');
    expect(fonts).toHaveLength(4);
    for (const family of ['fa-solid-900', 'fa-regular-400', 'fa-brands-400', 'fa-light-300']) {
      expect(fonts.some((link) => link.href.includes(family))).toBe(true);
    }
    const hrefs = links.map((link) => link.href);
    expect(hrefs.some((href) => href.endsWith('/libs/fontawesome/7.3.1/css/all.min.css'))).toBe(true);
    expect(hrefs.some((href) => href.endsWith('/fonts/alimama-fangyuanti.css'))).toBe(true);
    expect(hrefs.some((href) => href.endsWith('/fonts/noto-sans-sc.css'))).toBe(true);
    // 山映用系统 UI 字体，这四份拉丁字体样式表在这里是死重量
    expect(hrefs.some((href) => href.endsWith('/fonts/luo.css'))).toBe(false);
  });

  test('does not inject theme-specific CSS without server context', () => {
    const links = startDocumentLinks(null).map((link) => link.href);
    expect(links.some((href) => href.endsWith('/fonts/noto-sans-sc.css'))).toBe(true);
    expect(links.some((href) => href.startsWith('/themes/'))).toBe(false);
  });

  test('injects the selected stylesheet for every built-in theme', () => {
    for (const themeName of getAvailableThemes()) {
      const manifest = getThemeManifest(themeName);
      const links = startDocumentLinks(context(themeName)).map((link) => link.href);
      expect(links).toContain(`/themes/${themeName}/styles.css?v=${manifest.version}`);
    }
  });
});
