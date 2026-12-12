/**
 * Slots — 轻量级内容注入系统
 *
 * 现在只有两条真实的注入路径：
 * - 后台「设置 → 通用 → 代码注入」里的自定义 <head> 代码（custom_head_code）
 * - 活跃插件在 plugin.json 里声明的 hooks
 *
 * 原来还有一整套 slot_{name} 键（head_scripts / footer_scripts /
 * before_content / after_content / sidebar_top / sidebar_bottom）：读得到，
 * 但**从来没有任何写入路径** —— 后台没有输入框、schema 里没有默认值、
 * 安装脚本也不写它们。承载它们的 Slot 组件更是从未被挂载过，整套机制等于
 * 没实现过。现在只剩上面两条路。
 */

import { parseActivePlugins, getPluginHooksForSlot } from './plugins';
import SlotHeadClient from '@/components/blog/SlotHeadClient';

/**
 * 合并 slot 内容：活跃插件的 hooks
 */
function resolveSlotContent(slotName: string, options: Record<string, string>): string {
  const parts: string[] = [];

  const activePlugins = parseActivePlugins(options.active_plugins);
  if (activePlugins.length > 0) {
    const pluginHooks = getPluginHooksForSlot(slotName, activePlugins, options);
    parts.push(...pluginHooks);
  }

  return parts.join('\n');
}

/**
 * SlotHead 组件 — 渲染 head 内的 slot 内容
 * 合并：自定义 <head> 代码 + 插件 head_scripts hooks
 * 使用客户端 useEffect 直接插入原始 HTML 到 document.head，保留所有属性
 */
export function SlotHead({ options }: { options: Record<string, string> }) {
  const parts: string[] = [];
  // 自定义 <head> 代码（后台「设置 → 通用 → 代码注入」）：head 注入的唯一入口。
  //
  // 以前这里还并联了一个 slot_head_scripts 分支，但那个键从来没有人写入过 ——
  // 后台没有输入框、schema 里没有默认值、安装脚本也不写它。它读到的永远是空值，
  // 留着只会让人以为有第二条注入路径；更要命的是它在**有值**时会把下面的自定义
  // 代码整个顶掉（!slotContent 的短路），等于留了个随时能让统计脚本消失的暗门。
  if (options.custom_head_code) parts.push(options.custom_head_code);
  const activePlugins = parseActivePlugins(options.active_plugins);
  if (activePlugins.length > 0) {
    parts.push(...getPluginHooksForSlot('head_scripts', activePlugins, options));
  }
  const combined = parts.join('\n').trim();
  if (!combined) return null;
  return <SlotHeadClient html={combined} />;
}

/**
 * SlotFooter 组件 — 渲染 footer_scripts slot（插件 hooks）
 */
export function SlotFooter({ options }: { options: Record<string, string> }) {
  const content = resolveSlotContent('footer_scripts', options);
  if (!content) return null;
  return <div dangerouslySetInnerHTML={{ __html: content }} />;
}
