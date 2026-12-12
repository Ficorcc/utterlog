import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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
 */

const __dirname = resolve(fileURLToPath(import.meta.url), '..');
const REPO_ROOT = resolve(__dirname, '..', '..', '..');

const SLOTS = join(REPO_ROOT, 'app/start/src/web/lib/slots.tsx');
const SETTINGS = join(REPO_ROOT, 'app/admin/src/pages/Settings.tsx');

describe('head 注入：自定义 <head> 代码是唯一入口', () => {
  const slots = readFileSync(SLOTS, 'utf8');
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
    const settings = readFileSync(SETTINGS, 'utf8');
    for (const key of ['slot_head_scripts', 'slot_footer_scripts', 'slot_before_content', 'slot_after_content', 'slot_sidebar_top', 'slot_sidebar_bottom']) {
      expect(settings).not.toContain(key);
    }
  });

  test('从未被挂载的 Slot 组件与它的定义表已经删掉', () => {
    expect(code).not.toContain('SLOT_DEFINITIONS');
    expect(code).not.toMatch(/export function Slot\(/);
  });
});
