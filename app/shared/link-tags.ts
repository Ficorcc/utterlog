/**
 * 友链彩色标签：参照「碎言」友链页的符号标签体系。
 *
 * 预设 5 个标签，与参考图的颜色、图标一一对应：
 *   ♀ 女性（粉）  <> 技术（蓝）  ☕ 生活（绿）  🧠 思想（紫）  👍 推荐（黄）
 *
 * 前后台共用这一份定义：后台勾选的标签键与前台渲染的图标/颜色必须一致，
 * 否则后台选了「推荐」、前台却显示成别的符号。
 *
 * 存库形态：ul_links.tags 为逗号分隔的标签键/自定义标签名字符串，
 * 例如 `tech,life,thought,推荐`。预设标签用英文 key，自定义标签直接存标签名。
 */

export interface LinkTagDef {
  key: string;
  label: string;
  /** 前台 FontAwesome 图标类（无则渲染 symbol 文本） */
  faIcon?: string;
  /** 后台 / 无图标字体时的文本符号 */
  symbol: string;
  /** 前台 CSS 变量名（山映浅色/深色各一套值） */
  cssVar?: string;
  /** 兜底颜色，也是后台图标使用的颜色 */
  color: string;
}

export const LINK_TAG_DEFS: readonly LinkTagDef[] = [
  { key: 'female', label: '女性', faIcon: 'fa-solid fa-venus', symbol: '♀', cssVar: '--sy-tag-female', color: '#d84c8a' },
  { key: 'tech', label: '技术', symbol: '<>', cssVar: '--sy-tag-tech', color: '#2d8cf0' },
  { key: 'life', label: '生活', faIcon: 'fa-solid fa-mug-saucer', symbol: '☕', cssVar: '--sy-tag-life', color: '#1aa562' },
  { key: 'thought', label: '思想', faIcon: 'fa-solid fa-brain', symbol: '🧠', cssVar: '--sy-tag-thought', color: '#8b5cf6' },
  { key: 'recommend', label: '推荐', faIcon: 'fa-solid fa-thumbs-up', symbol: '👍', cssVar: '--sy-tag-recommend', color: '#e59400' },
];

const PRESET_MAP = new Map(LINK_TAG_DEFS.map((def) => [def.key, def]));

export const CUSTOM_LINK_TAG: LinkTagDef = {
  key: 'custom',
  label: '自定义',
  symbol: '✦',
  cssVar: '--sy-tag-custom',
  color: '#7c8594',
};

/** 把数据库里的 tags 字段解析成去重后的标签键/名称列表。 */
export function parseLinkTags(raw: unknown): string[] {
  const items = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[,，;；\s]+/)
      : [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    const tag = String(item || '').trim().slice(0, 24);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    result.push(tag);
  }
  return result;
}

/** 序列化回库，限制总长度与标签个数，避免脏数据把列撑爆。 */
export function serializeLinkTags(tags: string[]): string {
  return parseLinkTags(tags).slice(0, 12).join(',').slice(0, 200);
}

/** 按标签键取预设定义；自定义标签返回通用样式定义。 */
export function linkTagDef(key: string): LinkTagDef | null {
  const preset = PRESET_MAP.get(key);
  if (preset) return preset;
  if (!key || !key.trim()) return null;
  return { ...CUSTOM_LINK_TAG, key, label: key };
}

/** 将一串标签键映射成可渲染的定义，自动去重。 */
export function linkTagDefs(raw: unknown): LinkTagDef[] {
  return parseLinkTags(raw)
    .map((key) => linkTagDef(key))
    .filter((def): def is LinkTagDef => !!def);
}

/** 前台颜色（山映浅/深两套变量由 CSS 提供，这里只作无变量时的兜底）。 */
export function linkTagColor(def: LinkTagDef): string {
  return def.cssVar ? `var(${def.cssVar}, ${def.color})` : def.color;
}

/** 后台多选框用到的预设标签（分离出自定义标签用）。 */
export function splitLinkTags(raw: unknown): { presets: string[]; custom: string } {
  const tags = parseLinkTags(raw);
  return {
    presets: tags.filter((tag) => PRESET_MAP.has(tag)),
    custom: tags.filter((tag) => !PRESET_MAP.has(tag)).join(','),
  };
}
