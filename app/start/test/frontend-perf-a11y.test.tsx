import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { renderToString } from 'react-dom/server';
import { createRafThrottle, shouldRecomputeActive } from '../src/web/components/blog/TableOfContents';
import { publicPageHead } from '../src/lib/public-route';
import { heroWeatherDateParts } from '../src/web/themes/ShanYing/HeroWeather';

/**
 * 前端性能与可访问性的一组行为断言。
 *
 * 覆盖五件事：
 *   1. 目录的 scroll spy 用 rAF 合并同一帧内的多次滚动；
 *   2. 搜索结果页的 head 带 noindex，canonical 指向真实搜索地址；
 *   3. 评论 / 说说评论 / 友链申请三处都是真 <form>（回车能提交）；
 *   4. 全局样式里的无限动画都有 prefers-reduced-motion 守卫；
 *   5. 天气组件的 Intl 实例被复用，不再每次渲染重建。
 */

function sourceOf(relative: string) {
  return readFileSync(new URL(relative, import.meta.url), 'utf8');
}

/* ── 1. scroll spy 的 rAF 合并 ────────────────────────────────────── */

/** 装一个假的 rAF：回调先存起来，由测试决定什么时候跑。 */
function withFakeRaf(fn: (api: { pending: () => number; flush: () => void }) => void) {
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancel = globalThis.cancelAnimationFrame;
  const queued = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  (globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => {
    const id = nextId++;
    queued.set(id, cb);
    return id;
  };
  (globalThis as any).cancelAnimationFrame = (id: number) => {
    queued.delete(id);
  };
  try {
    fn({
      pending: () => queued.size,
      flush: () => {
        const items = [...queued.values()];
        queued.clear();
        for (const cb of items) cb(0);
      },
    });
  } finally {
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancel;
  }
}

describe('目录 scroll spy 的节流', () => {
  test('一帧内连续多次滚动只排一次计算', () => {
    withFakeRaf(({ pending, flush }) => {
      let runs = 0;
      const throttle = createRafThrottle(() => { runs += 1; });

      // 模拟一帧内的连续 scroll 事件
      throttle.trigger();
      throttle.trigger();
      throttle.trigger();
      throttle.trigger();

      // 只排了一帧 —— 没有把回调堆成一串
      expect(pending()).toBe(1);

      flush();
      expect(runs).toBe(1);
    });
  });

  test('这一帧跑完之后还能再排下一次', () => {
    withFakeRaf(({ pending, flush }) => {
      let runs = 0;
      const throttle = createRafThrottle(() => { runs += 1; });

      throttle.trigger();
      flush();
      expect(runs).toBe(1);

      throttle.trigger();
      expect(pending()).toBe(1);
      flush();
      expect(runs).toBe(2);
    });
  });

  test('卸载时把没跑的那一帧撤掉', () => {
    withFakeRaf(({ pending, flush }) => {
      let runs = 0;
      const throttle = createRafThrottle(() => { runs += 1; });

      throttle.trigger();
      throttle.cancel();
      expect(pending()).toBe(0);

      throttle.trigger();
      flush();
      expect(runs).toBe(1);
    });
  });

  test('滚动位置没变就不重算，resize 才强制重算', () => {
    expect(shouldRecomputeActive(null, 100)).toBe(true);
    expect(shouldRecomputeActive(100, 100)).toBe(false);
    expect(shouldRecomputeActive(100, 101)).toBe(true);
    // resize 会让标题的视口坐标整体变化，那次必须重算
    expect(shouldRecomputeActive(100, 100, true)).toBe(true);
  });

  test('组件把滚动监听接到了节流后的回调上，并缓存了上次的 active 项', () => {
    const source = sourceOf('../src/web/components/blog/TableOfContents.tsx');
    expect(source).toContain("scrollTarget.addEventListener('scroll', throttle.trigger");
    expect(source).toContain('let lastActiveId');
    expect(source).toContain('if (currentId === lastActiveId) return;');
  });
});

/* ── 2. 搜索结果页的 head ─────────────────────────────────────────── */

const site = {
  url: 'https://example.com',
  title: '示例站点',
  subtitle: '',
  logo: '',
  description: '',
  permalinkStructure: '/posts/%postname%',
  timeZone: 'UTC',
};

function headOf(data: any) {
  return publicPageHead(data) as any;
}

function robotsOf(head: any) {
  const tag = (head.meta || []).find((item: any) => item.name === 'robots');
  return tag ? String(tag.content || '') : '';
}

function canonicalOf(head: any) {
  const link = (head.links || []).find((item: any) => item.rel === 'canonical');
  return link ? String(link.href || '') : '';
}

describe('搜索结果页的索引策略', () => {
  const search = (query: string) => headOf({
    kind: 'search', site, query, results: [], mode: '', total: 0, timeZone: 'UTC',
  });

  test('搜索页的 head 带 noindex', () => {
    expect(robotsOf(search('测试'))).toContain('noindex');
  });

  test('canonical 指向带查询串的真实搜索地址', () => {
    expect(canonicalOf(search('测试'))).toBe('https://example.com/search?q=%E6%B5%8B%E8%AF%95');
  });

  test('没有查询词时 canonical 是 /search，索引策略不变', () => {
    expect(canonicalOf(search(''))).toBe('https://example.com/search');
    expect(robotsOf(search(''))).toContain('noindex');
  });

  test('其它页面的 head 不受影响：没有 robots meta，canonical 照旧', () => {
    const about = headOf({ kind: 'about', site });
    expect(robotsOf(about)).toBe('');
    expect(canonicalOf(about)).toBe('https://example.com/about');

    const archives = headOf({ kind: 'archives', site });
    expect(robotsOf(archives)).toBe('');
    expect(canonicalOf(archives)).toBe('https://example.com/archives');
  });
});

/* ── 3. 三处表单是真 <form> ────────────────────────────────────────── */

describe('表单是真正的 form 元素', () => {
  test('评论表单（普通形态）渲染出 form，提交按钮是 type=submit', async () => {
    const CommentForm = (await import('../src/web/components/blog/CommentForm')).default;
    const html = renderToString(<CommentForm postId={1} />);
    expect(html).toContain('<form');
    expect(html).toContain('type="submit"');
  });

  test('评论表单（回复的紧凑形态）也是 form', async () => {
    const CommentForm = (await import('../src/web/components/blog/CommentForm')).default;
    const html = renderToString(<CommentForm postId={1} compact />);
    expect(html).toContain('<form');
    expect(html).toContain('type="submit"');
  });

  test('评论表单的提交按钮不再挂 onClick（避免点击与 submit 跑两遍）', () => {
    const source = sourceOf('../src/web/components/blog/CommentForm.tsx');
    expect(source).not.toContain('onClick={handleSubmit}');
    expect(source).toContain('onSubmit={handleFormSubmit}');
  });

  test('说说评论表单是 form，提交按钮是 type=submit 且没有 onClick', () => {
    const source = sourceOf('../src/web/components/pages/moments/MomentsClient.tsx');
    expect(source).toContain('<form onSubmit={handleCommentFormSubmit}>');
    expect(source).toContain('type="submit" disabled={commentSubmitting}');
    expect(source).not.toContain('onClick={submitMomentComment}');
  });

  test('三套友链申请表单都是 form，提交按钮是 type=submit 且没有 onClick', () => {
    for (const file of [
      '../src/web/components/pages/links/ShanYingLinksView.tsx',
      '../src/web/components/pages/links/LegacyLinksView.tsx',
      '../src/web/components/pages/links/NebulaLinksView.tsx',
    ]) {
      const source = sourceOf(file);
      expect(source).toContain('onSubmit={handleApplyFormSubmit}');
      expect(source).toContain('type="submit"');
      expect(source).not.toContain('onClick={handleApply}');
    }
  });
});

/* ── 3.1 说说发布弹窗是真 form（回车能提交） ───────────────────────── */

describe('说说发布弹窗是真 form', () => {
  const source = sourceOf('../src/web/components/pages/moments/MomentsClient.tsx');

  /** 服务端渲染出「弹窗已打开」的说说页，返回其中发布表单的 HTML。 */
  async function composerFormHtml(): Promise<string> {
    const Page = (await import('../src/web/components/pages/moments/MomentsClient')).default;
    const html = renderToString(<Page initialLoaded initialMoments={[]} initialComposerOpen />);
    const start = html.indexOf('<form');
    const end = html.indexOf('</form>');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return html.slice(start, end + '</form>'.length);
  }

  test('发布弹窗的 DOM 里是一个 form 包住输入区', async () => {
    const form = await composerFormHtml();
    expect(form.startsWith('<form')).toBe(true);
    expect(form.endsWith('</form>')).toBe(true);
    // 输入区在表单里：文本框、工具按钮行、发布按钮
    expect(form).toContain('<textarea');
    expect(form).toContain('moments-composer-submit');
  });

  test('提交按钮是 type=submit，其余按钮全是 type=button', async () => {
    const form = await composerFormHtml();
    const buttons = [...form.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]);
    // 表情标签、添加图片、选择位置、取消、发布
    expect(buttons.length).toBeGreaterThan(1);
    const submitButtons = buttons.filter((b) => b.includes('type="submit"'));
    expect(submitButtons.length).toBe(1);
    for (const button of buttons) {
      if (button.includes('type="submit"')) continue;
      expect(button).toContain('type="button"');
    }
  });

  test('提交按钮不再挂 onClick（点击与 submit 不会跑两遍）', () => {
    expect(source).toContain('onSubmit={handleComposerFormSubmit}');
    expect(source).not.toContain('onClick={handlePublish}');
  });

  test('回车提交复用同一条发布路径', () => {
    expect(source).toContain('onKeyDown={handleComposerKeyDown}');
    expect(source).toContain('requestSubmit');
    // 提交逻辑还是原来那个 handler，没有另写一份
    expect(source).toContain('void handlePublish();');
  });

  test('表单里没渲染出来的按钮（删图 / 清除位置）也补了 type=button', () => {
    expect(source).toContain('type="button" onClick={() => removeImage(idx)}');
    expect(source).toMatch(/type="button" onClick=\{\(\) => setLocation\(''\)\}/);
  });
});

/* ── 4. 无限动画的 reduced-motion 守卫 ─────────────────────────────── */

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

describe('全局样式的动效守卫', () => {
  const css = sourceOf('../src/web/styles/globals.css');
  const blocks = mediaBlocks(css, 'prefers-reduced-motion:\\s*reduce');

  /** 在守卫块里找某个选择器，并看它有没有被关掉动画。 */
  function guarded(selector: string) {
    return blocks.some((block) => {
      const index = block.indexOf(selector);
      if (index < 0) return false;
      const slice = block.slice(index, index + 200);
      return /animation:\s*none/.test(slice);
    });
  }

  test('有 prefers-reduced-motion 的守卫块', () => {
    expect(blocks.length).toBeGreaterThan(0);
  });

  test('唱片自转（无限动画）被守卫覆盖', () => {
    expect(css).toMatch(/animation:\s*vinyl-spin[^{;]*infinite/);
    expect(guarded('.vinyl-spinning')).toBe(true);
  });

  test('仓库卡片转圈（无限动画）被守卫覆盖', () => {
    expect(css).toMatch(/animation:\s*github-repo-card-spin[^{;]*infinite/);
    expect(guarded('.github-repo-card__spinner')).toBe(true);
  });

  test('本来就有的守卫没被弄坏', () => {
    expect(guarded('.blog-squares rect')).toBe(true);
    expect(guarded('.blog-bars rect')).toBe(true);
    expect(guarded('.route-pending-bar')).toBe(true);
  });

  test('一次性动画（forwards）不受影响', () => {
    expect(css).toMatch(/animation:\s*mosaicReveal[^{;]*forwards/);
  });
});

/* ── 5. 天气组件的 Intl 实例复用 ──────────────────────────────────── */

/** 在 fn 执行期间统计 Intl.DateTimeFormat 的构造次数。 */
function withIntlCount<T>(fn: () => T): { result: T; count: number } {
  const original = Intl.DateTimeFormat;
  let count = 0;
  (Intl as any).DateTimeFormat = function (...args: any[]) {
    count += 1;
    return new (original as any)(...args);
  };
  try {
    const result = fn();
    return { result, count };
  } finally {
    (Intl as any).DateTimeFormat = original;
  }
}

describe('天气组件的 Intl 实例复用', () => {
  const now = new Date(Date.UTC(2026, 11, 13, 4, 0, 0));

  test('同一时区连续两次渲染，第二次不再构造 Intl 实例', () => {
    // 用一个别的测试没用过的时区，避免模块级缓存被前面的用例填过
    const zone = 'America/New_York';
    const first = withIntlCount(() => heroWeatherDateParts(now, zone));
    const second = withIntlCount(() => heroWeatherDateParts(now, zone));

    // 第一次要造出「日期 / 星期 / 农历」三个实例
    expect(first.count).toBe(3);
    // 第二次全部命中缓存
    expect(second.count).toBe(0);
  });

  test('格式化结果不受缓存影响', () => {
    const first = heroWeatherDateParts(now, 'Asia/Shanghai');
    const second = heroWeatherDateParts(now, 'Asia/Shanghai');
    expect(second).toEqual(first);
    expect(first.date).toBe('2026年12月13日');
    expect(first.weekday).toBe('星期日');
    expect(first.lunar).toContain('冬月');
  });
});
