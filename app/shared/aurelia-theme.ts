/**
 * Aurelia（琉璃）主题的后台设置项 —— 后台面板与前台主题共用。
 *
 * 对应 WordPress 主题「Aurelia」的 inc/customizer.php（原主题只有这一个
 * 定制器分区，标题「Aurelia 界面」）。字段名与原主题保持一致，方便对照：
 *
 *   aurelia_accent       主色（高亮、按钮、图表）        默认 #e0b184
 *   aurelia_surface      访客首次进入时的界面质感         默认 glass
 *   aurelia_hero_label   首页置顶版块上方的小标签         默认「最新一篇」
 *   aurelia_blog_title   文章列表页标题                  默认「全部文章」
 *   aurelia_blog_note    文章列表页副标题                默认「按时间倒序排列的长期记录」
 *   aurelia_footer_note  页脚署名（留空则用默认版权行）
 *   aurelia_friends      友链列表（每行：名称|链接|描述|头像|标签1,标签2）
 *
 * 值存在 options 表里，前台通过 ThemeContext.options 读取。
 *
 * 这个文件放在 app/shared/ 而不是主题目录里：后台管理端（app/admin）也要用
 * 同一份键名与颜色算法，两边各写一份迟早会对不上。后台那边用相对路径引
 * （见 admin/src/components/AureliaSettings.tsx），跟 permalink.ts 等既有
 * 共享模块一个路子。
 */

/** options 表里的键名。改这里的值等于改数据库键名，务必三处同步。 */
export const AURELIA_OPTION_KEYS = {
  accent: 'aurelia_accent',
  surface: 'aurelia_surface',
  heroLabel: 'aurelia_hero_label',
  blogTitle: 'aurelia_blog_title',
  blogNote: 'aurelia_blog_note',
  footerNote: 'aurelia_footer_note',
  friends: 'aurelia_friends',
} as const;

export type AureliaOptionKey = (typeof AURELIA_OPTION_KEYS)[keyof typeof AURELIA_OPTION_KEYS];

/**
 * 主色默认值。
 *
 * 原主题的 customizer 默认是 #dfae7b；本站移植时把 CSS 令牌定在了
 * #e0b184（与 aurelia-port.css 的 --accent 一致），这里跟着本站的值走，
 * 免得「面板默认值」和「样式默认值」差一个色号。
 */
export const AURELIA_ACCENT_DEFAULT = '#e0b184';

/** 界面质感白名单 —— 原主题的 aurelia_sanitize_surface。 */
export const AURELIA_SURFACES = ['glass', 'paper'] as const;
export type AureliaSurfaceOption = (typeof AURELIA_SURFACES)[number];

/** 页面文案的默认值 —— 与原主题 customizer 里的 default 一致。 */
export const AURELIA_COPY_DEFAULTS = {
  heroLabel: '最新一篇',
  blogTitle: '全部文章',
  blogNote: '按时间倒序排列的长期记录',
} as const;

export type AureliaCopy = {
  heroLabel: string;
  blogTitle: string;
  blogNote: string;
  footerNote: string;
};

type Rgb = { r: number; g: number; b: number };

function parseHex(input: string): Rgb | null {
  let hex = String(input || '').trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]+$/.test(hex)) return null;
  if (hex.length === 3) {
    hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
  }
  if (hex.length !== 6) return null;
  return {
    r: Number.parseInt(hex.slice(0, 2), 16),
    g: Number.parseInt(hex.slice(2, 4), 16),
    b: Number.parseInt(hex.slice(4, 6), 16),
  };
}

function toHex(r: number, g: number, b: number) {
  const part = (value: number) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

/**
 * 校验并归一化主色。
 * 非法值回落到默认值 —— 后台是自由输入框，用户可能敲 `#abc` 或 `#e0b184`
 * 或干脆漏了 `#`，这些都认；其余一律当默认值处理，不让坏值进 CSS。
 */
export function normalizeAureliaAccent(value: unknown): string {
  const rgb = parseHex(String(value || ''));
  if (!rgb) return AURELIA_ACCENT_DEFAULT;
  return toHex(rgb.r, rgb.g, rgb.b);
}

/**
 * 按亮度挑按钮上的文字色 —— 原主题的 aurelia_contrast_ink()。
 * 亮度算法（0.299R + 0.587G + 0.114B）与原主题一致，深浅模式的观感才不变。
 */
export function aureliaContrastInk(hex: string): string {
  const rgb = parseHex(hex);
  if (!rgb) return '#221708';
  const l = (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255;
  return l > 0.62 ? '#1b1712' : '#fdf8f0';
}

/**
 * 浅色模式下的主色。
 *
 * 原主题的定制器说明写着「深色模式使用此色的柔光版本，浅色模式会自动加深
 * 以保证对比度」，但它的代码只把同一个 --accent 写进 :root，浅色模式下
 * 浅主色压在浅底色上会糊。这里补上真正做到：亮度够高的主色在浅色模式
 * 下压暗一档，本来就够深的原样保留（免得把用户挑的颜色压成黑）。
 */
export function aureliaAccentForLight(hex: string): string {
  const rgb = parseHex(hex);
  if (!rgb) return AURELIA_ACCENT_DEFAULT;
  const l = (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255;
  if (l <= 0.45) return hex;
  const ratio = 0.34;
  return toHex(rgb.r * (1 - ratio), rgb.g * (1 - ratio), rgb.b * (1 - ratio));
}

/**
 * 主色相关的 CSS 变量。
 *
 * 变量名带 aurelia- 前缀，主题样式表再把它们映射到 --accent / --accent-ink
 * （映射放在 aurelia-extra.css，因为 aurelia-port.css 是脚本生成物）。
 * 这样后台改主色不需要动主题样式表，深浅色也各有一份值。
 */
export function aureliaAccentVars(options: Record<string, string | undefined> | null | undefined): Record<string, string> {
  const accent = normalizeAureliaAccent(options?.[AURELIA_OPTION_KEYS.accent]);
  const light = aureliaAccentForLight(accent);
  return {
    '--aurelia-accent': accent,
    '--aurelia-accent-ink': aureliaContrastInk(accent),
    '--aurelia-accent-light': light,
    '--aurelia-accent-light-ink': aureliaContrastInk(light),
  };
}

/** 界面质感（glass / paper），非法值回落到 glass。 */
export function normalizeAureliaSurface(value: unknown): AureliaSurfaceOption {
  return String(value || '').trim() === 'paper' ? 'paper' : 'glass';
}

/** 页面文案：空值回落到原主题的默认文案。 */
export function aureliaCopy(options: Record<string, string | undefined> | null | undefined): AureliaCopy {
  const opts = options || {};
  const pick = (key: string, fallback: string) => {
    const value = String(opts[key] ?? '').trim();
    return value || fallback;
  };
  return {
    heroLabel: pick(AURELIA_OPTION_KEYS.heroLabel, AURELIA_COPY_DEFAULTS.heroLabel),
    blogTitle: pick(AURELIA_OPTION_KEYS.blogTitle, AURELIA_COPY_DEFAULTS.blogTitle),
    blogNote: pick(AURELIA_OPTION_KEYS.blogNote, AURELIA_COPY_DEFAULTS.blogNote),
    // 页脚署名留空是有意义的 —— 空 = 用默认版权行，不是「没有版权行」。
    footerNote: String(opts[AURELIA_OPTION_KEYS.footerNote] ?? '').trim(),
  };
}

/** 友链列表的一行。格式与原主题的 aurelia_friend_links() 一致。 */
export type AureliaFriendLine = {
  name: string;
  url: string;
  desc: string;
  avatar: string;
  tags: string[];
};

/**
 * 解析友链列表文本。
 *
 * 每行：名称 | 链接 | 描述 | 头像地址 | 标签1,标签2
 * - 空行、以 # 开头的行跳过（# 开头当注释）
 * - 没有链接的行跳过
 * - 名称留空时用链接的域名兜底（与原主题一致）
 */
export function parseAureliaFriendLines(raw: unknown): AureliaFriendLine[] {
  const text = String(raw || '');
  const items: AureliaFriendLine[] = [];
  for (const line of text.split(/\r\n|\r|\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const parts = trimmed.split('|').map((part) => part.trim());
    const url = parts[1] || '';
    if (!url) continue;
    let host = '';
    try {
      host = new URL(url).host.replace(/^www\./, '');
    } catch {
      host = '';
    }
    items.push({
      name: parts[0] || host,
      url,
      desc: parts[2] || '',
      avatar: parts[3] || '',
      tags: parts[4] ? parts[4].split(',').map((tag) => tag.trim()).filter(Boolean) : [],
    });
  }
  return items;
}

/** 把友链列表序列化回文本（后台面板「载入站内友链」用）。 */
export function formatAureliaFriendLines(items: AureliaFriendLine[]): string {
  return items
    .map((item) => [item.name, item.url, item.desc, item.avatar, item.tags.join(',')].join(' | '))
    .join('\n');
}
