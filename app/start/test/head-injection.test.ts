import { describe, expect, test } from 'bun:test';
import { SlotHead } from '../src/web/lib/slots';

/**
 * 自定义 <head> 代码是 head 注入的**唯一入口**，不许再长出第二条并行的路。
 *
 * 背景（2026-12-13 清理死代码）：
 *   以前 SlotHead 里并联着两条路：
 *     const slotContent = options.slot_head_scripts;
 *     if (slotContent) parts.push(slotContent);
 *     if (!slotContent && options.custom_head_code) parts.push(options.custom_head_code);
 *
 *   slot_head_scripts 这个键**从来没有任何写入路径**（后台没有输入框、
 *   schema 里没有默认值、安装脚本也不写它），读到的永远是空值。真正在用的
 *   是 custom_head_code —— 后台「设置 → 通用 → 代码注入」的唯一字段。
 *
 *   更要命的是那个 `!slotContent` 短路：哪天这个键有了值（补个输入框、
 *   或者手工往 options 里塞一条），custom_head_code 会被**静默丢弃** ——
 *   统计脚本就这么无声无息地消失了。所以这条分支连同它的一整套兄弟
 *   （slot_* 六个键、从未被挂载的 Slot 组件）一起清掉了。
 *
 * 这里断言的是 SlotHead **交出去的内容**：自定义代码原样送达注入组件，
 * 没有被任何东西顶掉。
 */

/** SlotHead 不含 hook，可以直接调用，拿到它交给注入组件的那段 HTML。 */
function injectedHtml(options: Record<string, string>): string {
  const element = SlotHead({ options }) as { props?: { html?: string } } | null;
  if (!element) return '';
  return String(element.props?.html ?? '');
}

describe('head 注入：自定义 <head> 代码是唯一入口', () => {
  test('自定义代码原样交给注入组件', () => {
    const html = injectedHtml({ custom_head_code: '<script src="https://stats.test/a.js"></script>' });
    expect(html).toContain('<script src="https://stats.test/a.js"></script>');
  });

  test('没有自定义代码时不注入任何东西', () => {
    expect(injectedHtml({})).toBe('');
  });

  test('自定义代码不会被任何别的键顶掉', () => {
    // 以前这里并联着一个 slot_head_scripts 分支，那边有值时自定义代码就被丢掉。
    const html = injectedHtml({
      custom_head_code: '<meta name="probe" content="kept">',
      slot_head_scripts: '<meta name="probe" content="dropped">',
    });
    expect(html).toContain('kept');
    expect(html).not.toContain('dropped');
  });

  test('自定义代码是空串时按没有内容处理', () => {
    expect(injectedHtml({ custom_head_code: '' })).toBe('');
  });
});
