import { describe, expect, test } from 'bun:test';

/**
 * 蔚蓝主题的「减弱动态效果」守卫。
 *
 * 系统里开了 prefers-reduced-motion 的访客不该被无限动画反复闪。
 * 之前只有 header 过渡和页面切换两条窄规则，页面里其它无限动画
 * （天气转圈 azure-weather-spin、new 徽章抖动 new-shake）照跑不停。
 *
 * CSS 没有 DOM 可断言，所以这里解析样式表本身：把
 * `@media (prefers-reduced-motion: reduce)` 块切出来，检查里面是不是
 * 有一条覆盖整棵树的通配规则（而不是去核对某一行字面量）。
 */

const STYLES = new URL('../src/web/themes/Azure/styles.css', import.meta.url);
const MANIFEST = new URL('../src/web/themes/Azure/theme.json', import.meta.url);

/** 取出所有 `@media (<condition>) { … }` 的块体（按花括号配平）。 */
function mediaBlocks(css: string, condition: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`@media\\s*\\(\\s*${condition}\\s*\\)\\s*\\{`, 'g');
  let match: RegExpExecArray | null;
  while ((match = re.exec(css))) {
    let depth = 1;
    let i = match.index + match[0].length;
    for (; i < css.length && depth > 0; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
    }
    out.push(css.slice(match.index + match[0].length, i - 1));
  }
  return out;
}

async function styles() {
  return Bun.file(STYLES).text();
}

describe('蔚蓝主题的动效守卫', () => {
  test('有一条覆盖整棵树的通配规则，把动画时长压到 0、迭代次数压到 1', async () => {
    const blocks = mediaBlocks(await styles(), 'prefers-reduced-motion:\\s*reduce');
    expect(blocks.length).toBeGreaterThan(0);

    const wildcard = blocks.find((block) =>
      // 选择器里有通配的 *，且声明里带 !important 的三条压制规则
      /[^*]\*\s*(,|\{)/.test(block)
      && /animation-duration:\s*0\.01ms\s*!important/.test(block)
      && /animation-iteration-count:\s*1\s*!important/.test(block)
      && /transition-duration:\s*0\.01ms\s*!important/.test(block),
    );
    expect(wildcard).toBeDefined();
  });

  test('通配规则挂在主题作用域上（只影响本主题，不误伤其它页面）', async () => {
    const blocks = mediaBlocks(await styles(), 'prefers-reduced-motion:\\s*reduce');
    const wildcard = blocks.find((block) => /animation-iteration-count:\s*1\s*!important/.test(block));
    expect(wildcard).toContain("html[data-theme='Azure']");
  });

  test('两个无限动画都在守卫覆盖范围内', async () => {
    const css = await styles();
    // 天气转圈与 new 徽章抖动都是 infinite，必须被通配规则压住
    expect(css).toMatch(/animation:\s*azure-weather-spin[^{;]*infinite/);
    expect(css).toMatch(/animation:\s*new-shake[^{;]*infinite/);
    expect(css).toContain('@keyframes azure-weather-spin');
    expect(css).toContain('@keyframes new-shake');
  });
});

describe('蔚蓝主题的版本号', () => {
  test('改过样式表之后版本号必须升，否则线上样式表不会刷新', async () => {
    const manifest = JSON.parse(await Bun.file(MANIFEST).text());
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    // 动效守卫是在 2.1.2 之后加的，版本号必须已经越过它
    const [major, minor, patch] = manifest.version.split('.').map(Number);
    const past = major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patch > 2)));
    expect(past).toBe(true);
  });
});
