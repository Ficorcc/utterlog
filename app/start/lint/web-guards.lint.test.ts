import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * 静态守卫：前台源码里的约定。
 *
 * 这些断言看的是「某个文件里有没有写某几行」「某个键还在不在」—— 没有
 * 运行时行为可断言，属于 lint 而不是测试。跑法：bun run test:lint。
 */

const START_SRC = resolve(import.meta.dir, '..', 'src');
const REPO_ROOT = resolve(START_SRC, '..', '..', '..');

function sourceOf(relative: string) {
  return readFileSync(join(START_SRC, relative), 'utf8');
}

describe('head 注入：自定义 <head> 代码是唯一入口', () => {
  /**
   * 自定义 <head> 代码是 head 注入的唯一入口，不许再长出第二条并行的路。
   *
   * 背景（2026-12-13 清理死代码）：
   *   以前 SlotHead 里并联着两条路：
   *     const slotContent = options.slot_head_scripts;
   *     if (slotContent) parts.push(slotContent);
   *     if (!slotContent && options.custom_head_code) parts.push(options.custom_head_code);
   *
   *   slot_head_scripts 这个键从来没有任何写入路径（后台没有输入框、
   *   schema 里没有默认值、安装脚本也不写它），读到的永远是空值。真正在用的
   *   是 custom_head_code —— 后台「设置 → 通用 → 代码注入」的唯一字段。
   *
   *   更要命的是那个 !slotContent 短路：哪天这个键有了值，custom_head_code
   *   会被静默丢弃 —— 统计脚本就这么无声无息地消失了。所以这条分支连同它
   *   的一整套兄弟（slot_* 六个键、从未被挂载的 Slot 组件）一起清掉了。
   */
  const slots = sourceOf('web/lib/slots.tsx');
  /** 只看代码行 —— 注释里会提到这些名字（解释历史），那是给人看的。 */
  const code = slots
    .split('\n')
    .filter((line) => !line.trim().startsWith('*') && !line.trim().startsWith('//'))
    .join('\n');

  test('没有 slot_head_scripts 这个键了', () => {
    expect(code).not.toContain('slot_head_scripts');
  });

  test('custom_head_code 无条件注入，不再被任何东西短路', () => {
    expect(code).toContain("if (options.custom_head_code) parts.push(options.custom_head_code);");
    expect(code).not.toMatch(/!slotContent|!slot_content/);
  });

  test('slot_* 那一整套键在后台表单里也不再挂着', () => {
    const settings = readFileSync(join(REPO_ROOT, 'app/admin/src/pages/Settings.tsx'), 'utf8');
    for (const key of ['slot_head_scripts', 'slot_footer_scripts', 'slot_before_content', 'slot_after_content', 'slot_sidebar_top', 'slot_sidebar_bottom']) {
      expect(settings).not.toContain(key);
    }
  });

  test('从未被挂载的 Slot 组件与它的定义表已经删掉', () => {
    expect(code).not.toContain('SLOT_DEFINITIONS');
    expect(code).not.toMatch(/export function Slot\(/);
  });
});

describe('友链最后更新时间按站点时区算', () => {
  /**
   * 友链「最后更新时间」必须按站点时区算。
   *
   * 这个函数 SSR 和客户端各跑一次：服务器在 America/Los_Angeles（Bun 进程按 UTC），
   * 读者浏览器在本地时区。用 new Date().getFullYear()/getMonth()/getDate() 时，
   * 同一个时间戳两边算出的日期差一天 —— React 一比对就是 hydration 失败（#418），
   * 页面反复重渲染。线上 36 条友链里有 6 条日期对不上。
   *
   * 这个 bug 一度被误判成 View Transition 引起的：开了 view transition 只是把
   * 静默的 mismatch 放大成看得见的死循环，回滚它并没有修掉根因。
   *
   * 源码守卫而不是行为测试：格式化函数在组件文件里没导出，与其为测试改导出，
   * 不如直接钉住「不许在这个函数里用本地时区 API」这条约束。
   */
  const text = sourceOf('web/components/pages/links/LegacyLinksView.tsx');

  function formatLastPostBody(source: string) {
    const start = source.indexOf('function formatLastPost');
    expect(start).toBeGreaterThan(-1);
    // 到下一个顶层 function 为止
    const rest = source.slice(start + 10);
    const end = rest.indexOf('\nfunction ');
    return rest.slice(0, end > -1 ? end : rest.length);
  }

  test('formatLastPost 收站点时区作参数', () => {
    expect(formatLastPostBody(text)).toContain('timeZone: string');
  });

  test('不用 new Date() 的本地时区方法 —— 那是 hydration 失败的根因', () => {
    const body = formatLastPostBody(text);
    for (const banned of ['getFullYear()', 'getMonth()', 'getDate()']) {
      expect(body).not.toContain(banned);
    }
  });

  test('日期换算走 datePartsInTimeZone', () => {
    expect(text).toContain("import { datePartsInTimeZone } from '@/lib/timezone'");
    expect(formatLastPostBody(text)).toContain('datePartsInTimeZone');
  });

  test('时区值取自服务端下发的主题上下文，保证两端一致', () => {
    expect(text).toContain('useThemeContext');
    expect(text).toContain('formatLastPost(link.last_post_at, timeZone)');
  });

  test('相对天数按日历天算，不是按 86400 秒整除', () => {
    const body = formatLastPostBody(text);
    // 整除写法会把「昨天 23:50」算成 0 天前
    expect(body).not.toMatch(/Date\.now\(\)\s*\/\s*1000\s*-\s*ts\)\s*\/\s*86400/);
    expect(body).toContain('dayNumberInTimeZone');
  });
});

describe('目录 scroll spy 的接线', () => {
  const source = sourceOf('web/components/blog/TableOfContents.tsx');

  test('组件把滚动监听接到了节流后的回调上，并缓存了上次的 active 项', () => {
    expect(source).toContain("scrollTarget.addEventListener('scroll', throttle.trigger");
    expect(source).toContain('let lastActiveId');
    expect(source).toContain('if (currentId === lastActiveId) return;');
  });
});

describe('表单的提交按钮不再挂 onClick', () => {
  // 提交按钮同时挂 onClick 与 onSubmit 时，点击会跑两遍提交。
  test('评论表单', () => {
    const source = sourceOf('web/components/blog/CommentForm.tsx');
    expect(source).not.toContain('onClick={handleSubmit}');
    expect(source).toContain('onSubmit={handleFormSubmit}');
  });

  test('说说评论表单', () => {
    const source = sourceOf('web/components/pages/moments/MomentsClient.tsx');
    expect(source).toContain('<form onSubmit={handleCommentFormSubmit}>');
    expect(source).toContain('type="submit" disabled={commentSubmitting}');
    expect(source).not.toContain('onClick={submitMomentComment}');
  });

  test('说说发布弹窗', () => {
    const source = sourceOf('web/components/pages/moments/MomentsClient.tsx');
    expect(source).toContain('onSubmit={handleComposerFormSubmit}');
    expect(source).not.toContain('onClick={handlePublish}');
    expect(source).toContain('onKeyDown={handleComposerKeyDown}');
    expect(source).toContain('requestSubmit');
    // 提交逻辑还是原来那个 handler，没有另写一份
    expect(source).toContain('void handlePublish();');
  });

  test('表单里没渲染出来的按钮（删图 / 清除位置）也补了 type=button', () => {
    const source = sourceOf('web/components/pages/moments/MomentsClient.tsx');
    expect(source).toContain('type="button" onClick={() => removeImage(idx)}');
    expect(source).toMatch(/type="button" onClick=\{\(\) => setLocation\(''\)\}/);
  });

  test('三套友链申请表单', () => {
    for (const file of [
      'web/components/pages/links/ShanYingLinksView.tsx',
      'web/components/pages/links/LegacyLinksView.tsx',
      'web/components/pages/links/NebulaLinksView.tsx',
    ]) {
      const source = sourceOf(file);
      expect(source).toContain('onSubmit={handleApplyFormSubmit}');
      expect(source).toContain('type="submit"');
      expect(source).not.toContain('onClick={handleApply}');
    }
  });
});

describe('图片的显式尺寸约定', () => {
  /**
   * 第四轮审计 P3-2：/about 与 /dashboard 上的 <img> 全部缺 width/height，
   * 图片到达时把周围内容顶一下（CLS）。
   *
   * 关于页 / 音乐播放器 / 头部 / 页脚里的 <img> 是用户上传图或运行时才知道的图，
   * 尺寸只能按容器给，所以用源码断言把约定钉住。
   */
  test('关于页', () => {
    const about = sourceOf('web/components/pages/about/AboutContent.tsx');
    // hero 头像：容器固定 112×112
    expect(about).toContain('className="about-avatar" width={112} height={112}');
    // 好物封面：容器 aspect-ratio 4/3，最小列宽 140
    expect(about).toContain('width={140} height={105}');
  });

  test('关于页音乐播放器', () => {
    const player = sourceOf('web/components/pages/about/AboutMusicPlayer.tsx');
    // 唱臂素材固有尺寸 305×555
    expect(player).toContain('tonearm.png" alt="" width={305} height={555}');
    // 唱片封面：内圈 200×200 正方形
    expect(player).toContain('width={200} height={200}');
  });

  test('主题头部与页脚', () => {
    const header = sourceOf('web/themes/ShanYing/Header.tsx');
    expect(header).toContain('alt="" width={30} height={30}');

    const footer = sourceOf('web/themes/ShanYing/Footer.tsx');
    // 场景图固有尺寸 1774×887
    expect(footer).toContain('width={1774} height={887}');
    // 在线访客小头像 30×30
    expect(footer).toContain('alt="" width={30} height={30}');
  });
});

describe('山映足迹页容器不铺白底', () => {
  /**
   * globals.css / _base 的 .footprint-page 基线是 --color-bg-card（山映下纯白），
   * 会把 .sy-main 的网格纸背景整块盖住，顶端标题栏看着像一张白卡片。
   * 只在本主题下把容器放透明；Azure 仍走它自己的白底卡片。
   */
  test('ShanYing 主题样式把 .footprint-page 背景设为 transparent', () => {
    const css = sourceOf('web/themes/ShanYing/styles.css');
    expect(css).toMatch(/html\[data-theme='ShanYing'\] \.footprint-page\s*\{\s*background:\s*transparent;\s*\}/);
  });

  test('地图图层浅色模式走 multiply 去白底，暗色模式不混合', () => {
    const css = sourceOf('web/themes/ShanYing/styles.css');
    expect(css).toMatch(/html\[data-theme='ShanYing'\] \.footprint-map \.amap-container\s*\{[^}]*background:\s*transparent;[^}]*background-image:\s*none;/);
    expect(css).toMatch(/html\[data-theme='ShanYing'\]:not\(\[data-shanying-mode='dark'\]\) \.footprint-map-layer\s*\{\s*mix-blend-mode:\s*multiply;/);
    expect(css).toMatch(/prefers-color-scheme: dark[\s\S]*mix-blend-mode:\s*normal;/);
  });
});
