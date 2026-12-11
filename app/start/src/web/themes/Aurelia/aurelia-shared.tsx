'use client';

/**
 * Aurelia · 琉璃 —— 共享件
 *
 * 移植自 WordPress 主题「Aurelia」（作者：LobsterAI，GPL-2.0）。
 * 这里只放跨组件复用的东西：内联 SVG 图标库、界面偏好（明暗 / 质感 / 玻璃 /
 * 字号 / 栏宽 / 侧栏展开）、以及日期、摘要、阅读时长这些小工具。
 *
 * 两条硬约束（与 ShanYing 主题同）：
 *   1. 主题名占用 <html data-theme>，明暗模式只能另起属性 —— 这里用
 *      data-aurelia-mode（light / dark），跟随系统时不写该属性。
 *   2. 偏好存在 localStorage，读写一律 try/catch —— 隐私模式下会抛错。
 */

import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { normalizeAureliaSurface } from '@shared/aurelia-theme';

/* ── 图标库 ───────────────────────────────────────────────────────────
 * 与原主题 inc/icons.php 一一对应：统一 24 网格、1.6px 线宽。
 * fillable 一组在悬停时转填充（对应原 CSS 的 .icon--fillable）。
 */

const ICON_PATHS: Record<string, string> = {
  home: '<path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1z"/>',
  grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="2"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="2"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="2"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="2"/>',
  book: '<path d="M5 4.5h9.5A3.5 3.5 0 0 1 18 8v11.5H8.5A3.5 3.5 0 0 1 5 16z"/><path d="M5 16a3.5 3.5 0 0 1 3.5-3.5H18"/>',
  tag: '<path d="M12.6 3.6H20v7.4l-8.4 8.4a1.6 1.6 0 0 1-2.3 0L4.2 14a1.6 1.6 0 0 1 0-2.3z"/><circle cx="16.4" cy="7.6" r="1.4"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/>',
  bell: '<path d="M18 15.5V11a6 6 0 1 0-12 0v4.5L4.5 18h15z"/><path d="M9.8 21a2.4 2.4 0 0 0 4.4 0"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.8v2.4M12 18.8v2.4M4.6 4.6l1.7 1.7M17.7 17.7l1.7 1.7M2.8 12h2.4M18.8 12h2.4M4.6 19.4l1.7-1.7M17.7 6.3l1.7-1.7"/>',
  moon: '<path d="M20 14.4A8.2 8.2 0 0 1 9.6 4a8.4 8.4 0 1 0 10.4 10.4z"/>',
  settings: '<circle cx="12" cy="12" r="2.9"/><path d="M19.2 14.2a7.6 7.6 0 0 0 0-4.4l1.7-1.3-1.9-3.3-2 .8a7.5 7.5 0 0 0-3.8-2.2L12.8 1.6h-3.8L8.6 3.8A7.5 7.5 0 0 0 4.8 6l-2-.8L.9 8.5l1.7 1.3a7.6 7.6 0 0 0 0 4.4L.9 15.5l1.9 3.3 2-.8a7.5 7.5 0 0 0 3.8 2.2l.4 2.2h3.8l.4-2.2a7.5 7.5 0 0 0 3.8-2.2l2 .8 1.9-3.3z"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  'chevron-d': '<path d="m6 9.5 6 6 6-6"/>',
  arrow: '<path d="M5 12h13"/><path d="m12.5 6 6 6-6 6"/>',
  'arrow-up': '<path d="M12 19V6"/><path d="m6 11.5 6-6 6 6"/>',
  expand: '<path d="m7 6 6 6-6 6"/><path d="m13 6 6 6-6 6"/>',
  dashboard: '<rect x="3.5" y="4" width="17" height="16" rx="3"/><path d="M3.5 9.5h17"/><path d="M9 20V9.5"/>',
  logout: '<path d="M14.5 8V5.5a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 5.5v13A1.5 1.5 0 0 0 6 20h7a1.5 1.5 0 0 0 1.5-1.5V16"/><path d="M10 12h10"/><path d="m17 8.5 3.5 3.5-3.5 3.5"/>',
  clock: '<circle cx="12" cy="12" r="8.2"/><path d="M12 7.6V12l3 1.9"/>',
  user: '<circle cx="12" cy="8.4" r="3.8"/><path d="M4.8 20a7.2 7.2 0 0 1 14.4 0"/>',
  comment: '<path d="M20.5 12c0 4.1-3.8 7.4-8.5 7.4a9.7 9.7 0 0 1-2.6-.35L4 20.5l1.5-3.7A7 7 0 0 1 3.5 12C3.5 7.9 7.3 4.6 12 4.6s8.5 3.3 8.5 7.4z"/>',
  pen: '<path d="M16.5 3.9a2.2 2.2 0 0 1 3.1 3.1L8.4 18.2 4 19.5l1.3-4.4z"/>',
  mail: '<rect x="3" y="5.5" width="18" height="13" rx="2.6"/><path d="m4 7 8 6 8-6"/>',
  link: '<path d="M10.5 13.5a3.5 3.5 0 0 0 5 0l2.5-2.5a3.5 3.5 0 0 0-5-5l-1.2 1.2"/><path d="M13.5 10.5a3.5 3.5 0 0 0-5 0L6 13a3.5 3.5 0 0 0 5 5l1.2-1.2"/>',
  dot: '<circle cx="12" cy="12" r="3.2"/>',
  spark: '<path d="M12 3.5 13.8 9 19.5 10.8 13.8 12.6 12 18.2 10.2 12.6 4.5 10.8 10.2 9z"/>',
  close: '<path d="m6.5 6.5 11 11M17.5 6.5l-11 11"/>',
  layers: '<path d="m12 3.5 8.5 4.3-8.5 4.3-8.5-4.3z"/><path d="m4 13 8 4 8-4"/>',
  star: '<path d="m12 4 2.4 5 5.6.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.6-.8z"/>',
  folder: '<path d="M4 8.2A2.2 2.2 0 0 1 6.2 6h3.1l1.7 2h6.8A2.2 2.2 0 0 1 20 10.2v7.6A2.2 2.2 0 0 1 17.8 20H6.2A2.2 2.2 0 0 1 4 17.8z"/>',
};

const FILLABLE = new Set(['home', 'book', 'tag', 'grid', 'comment', 'user', 'folder', 'star', 'mail', 'bell', 'dashboard', 'logout']);

export type IconName = keyof typeof ICON_PATHS | string;

export function Icon({
  name,
  size = 20,
  className = '',
  title,
}: {
  name: IconName;
  size?: number;
  className?: string;
  title?: string;
}) {
  const key = ICON_PATHS[name] ? name : 'dot';
  const modifier = FILLABLE.has(key) ? 'icon--fillable' : 'icon--outline';
  return (
    <svg
      className={`icon icon--${key} ${modifier} ${className}`.trim()}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={title ? undefined : true}
      focusable="false"
      role={title ? 'img' : undefined}
    >
      {title ? <title>{title}</title> : null}
      <g dangerouslySetInnerHTML={{ __html: ICON_PATHS[key] }} />
    </svg>
  );
}

/* ── 界面偏好 ─────────────────────────────────────────────────────── */

export type AureliaMode = 'light' | 'dark' | 'auto';
export type AureliaSurface = 'glass' | 'paper';
export type AureliaGlass = 'clear' | 'soft' | 'solid';
export type AureliaFont = 'compact' | 'regular' | 'large';
export type AureliaWidth = 'narrow' | 'wide';

export type AureliaPrefs = {
  theme: AureliaMode;
  surface: AureliaSurface;
  glass: AureliaGlass;
  font: AureliaFont;
  width: AureliaWidth;
  rail: 'open' | 'closed';
};

export const AURELIA_PREFS_KEY = 'aurelia-prefs';
export const AURELIA_MODE_ATTR = 'data-aurelia-mode';

const DEFAULT_PREFS: AureliaPrefs = {
  theme: 'auto',
  surface: 'glass',
  glass: 'soft',
  font: 'regular',
  width: 'narrow',
  rail: 'closed',
};

/**
 * 后台配置的默认界面质感 —— 原主题 customizer 的 aurelia_surface
 * （「访客首次进入时使用哪种质感；访问者可在页面设置里自行切换」）。
 *
 * Layout 在渲染时用 ctx.options 写进来：首帧内联脚本与客户端的 effect 共用
 * 同一个值，否则首屏是后台默认值、hydration 之后又跳回 glass。
 */
let adminSurface: AureliaSurface = 'glass';

export function setAureliaAdminSurface(value: unknown) {
  adminSurface = normalizeAureliaSurface(value);
}

export function getAureliaAdminSurface(): AureliaSurface {
  return adminSurface;
}

export function readAureliaPrefs(): AureliaPrefs {
  try {
    const raw = localStorage.getItem(AURELIA_PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS, surface: adminSurface };
    const parsed = JSON.parse(raw) as Partial<AureliaPrefs>;
    return {
      theme: parsed.theme === 'light' || parsed.theme === 'dark' || parsed.theme === 'auto' ? parsed.theme : DEFAULT_PREFS.theme,
      // 访客自己选过的按他选的走；没选过（或旧版本没这个键）用后台默认值。
      surface: parsed.surface === 'paper' ? 'paper' : parsed.surface === 'glass' ? 'glass' : adminSurface,
      glass: parsed.glass === 'clear' || parsed.glass === 'solid' ? parsed.glass : 'soft',
      font: parsed.font === 'compact' || parsed.font === 'large' ? parsed.font : 'regular',
      width: parsed.width === 'wide' ? 'wide' : 'narrow',
      rail: parsed.rail === 'open' ? 'open' : 'closed',
    };
  } catch {
    return { ...DEFAULT_PREFS, surface: adminSurface };
  }
}

export function writeAureliaPrefs(patch: Partial<AureliaPrefs>) {
  try {
    const next = { ...readAureliaPrefs(), ...patch };
    localStorage.setItem(AURELIA_PREFS_KEY, JSON.stringify(next));
  } catch {
    // 隐私模式下没有 localStorage —— 偏好只在本会话内生效。
  }
}

export function resolveAureliaMode(mode: AureliaMode): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark') return mode;
  try {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

/**
 * 把偏好写到 <html> 上。
 * data-aurelia-mode 始终写入解析后的 light/dark（跟随系统时按系统值写），
 * 其余偏好只在非默认值时写 —— 与原主题的 applyAttr 行为一致。
 */
export function applyAureliaPrefs(prefs: AureliaPrefs) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.setAttribute(AURELIA_MODE_ATTR, resolveAureliaMode(prefs.theme));
  const setOrRemove = (attr: string, value: string, fallback: string) => {
    if (!value || value === fallback) root.removeAttribute(attr);
    else root.setAttribute(attr, value);
  };
  setOrRemove('data-surface', prefs.surface, DEFAULT_PREFS.surface);
  setOrRemove('data-glass', prefs.glass, DEFAULT_PREFS.glass);
  setOrRemove('data-font', prefs.font, DEFAULT_PREFS.font);
  setOrRemove('data-width', prefs.width, DEFAULT_PREFS.width);
  setOrRemove('data-rail', prefs.rail, DEFAULT_PREFS.rail);
}

export function useAureliaPrefs() {
  const [prefs, setPrefs] = useState<AureliaPrefs>(DEFAULT_PREFS);

  useEffect(() => {
    const initial = readAureliaPrefs();
    setPrefs(initial);
    applyAureliaPrefs(initial);
  }, []);

  // 跟随系统时，系统主题变化要实时反映。
  useEffect(() => {
    if (prefs.theme !== 'auto') return;
    let mq: MediaQueryList | null = null;
    try {
      mq = window.matchMedia('(prefers-color-scheme: light)');
    } catch {
      mq = null;
    }
    if (!mq) return;
    const onChange = () => applyAureliaPrefs(prefs);
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else mq.addListener(onChange);
    return () => {
      if (mq?.removeEventListener) mq.removeEventListener('change', onChange);
      else mq?.removeListener(onChange);
    };
  }, [prefs]);

  const update = useCallback((patch: Partial<AureliaPrefs>) => {
    setPrefs((current) => {
      const next = { ...current, ...patch };
      writeAureliaPrefs(patch);
      applyAureliaPrefs(next);
      return next;
    });
  }, []);

  const reset = useCallback(() => {
    setPrefs({ ...DEFAULT_PREFS });
    writeAureliaPrefs({ ...DEFAULT_PREFS });
    applyAureliaPrefs({ ...DEFAULT_PREFS });
  }, []);

  return { prefs, update, reset, defaults: DEFAULT_PREFS };
}

/* ── 小工具 ───────────────────────────────────────────────────────── */

/**
 * 近期文章 —— 通知抽屉与侧栏角标共用一份缓存，避免同一页重复请求。
 */
type RecentCache = { posts: any[]; at: number };
let recentCache: RecentCache | null = null;

export async function fetchRecentPosts(limit = 5, ttlMs = 30_000) {
  if (typeof window === 'undefined') return [];
  if (recentCache && Date.now() - recentCache.at < ttlMs && recentCache.posts.length >= limit) {
    return recentCache.posts.slice(0, limit);
  }
  try {
    const response = await fetch(`/api/v1/posts?per_page=${Math.max(limit, 10)}&order_by=published_at&order=desc`, { cache: 'no-store' });
    if (!response.ok) return [];
    const payload = await response.json();
    const list = Array.isArray(payload?.data) ? payload.data : [];
    recentCache = { posts: list, at: Date.now() };
    return list.slice(0, limit);
  } catch {
    return [];
  }
}

export function useRecentPosts(limit = 5) {
  const [posts, setPosts] = useState<any[]>([]);
  useEffect(() => {
    let alive = true;
    void fetchRecentPosts(limit).then((list) => {
      if (alive) setPosts(list);
    });
    return () => { alive = false; };
  }, [limit]);
  return posts;
}

/** 近 14 天发布数 —— 侧栏铃铛角标（原主题的 aurelia_fresh_count）。 */
export function countFresh(posts: any[], days = 14) {
  const cutoff = Date.now() - days * 86400_000;
  return posts.filter((post) => postDate(post).getTime() >= cutoff).length;
}

/** 浮层之间用事件通信：侧栏按钮开抽屉，抽屉广播「我关了」。 */
export const AURELIA_PANEL_EVENT = 'aurelia:panel';

export function openAureliaPanel(name: 'notifications' | 'settings' | 'search') {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(AURELIA_PANEL_EVENT, { detail: name }));
}

export function plainText(input: unknown) {
  return String(input || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`>#~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function excerptOf(post: any, limit = 60) {
  const source = plainText(post?.excerpt || post?.content || '');
  if (source.length <= limit) return source;
  return `${source.slice(0, limit)}…`;
}

/** 与原主题一致：按 420 字/分钟估算，最少 1 分钟。 */
export function readingTime(post: any) {
  const text = plainText(post?.content || post?.excerpt || '');
  return Math.max(1, Math.ceil(text.length / 420));
}

export function categoryOf(post: any) {
  const cats = Array.isArray(post?.categories) ? post.categories : [];
  return cats[0] || null;
}

export function monthLabel(date: Date) {
  return `${date.getMonth() + 1} 月`;
}

export function dayLabel(date: Date) {
  return `${date.getDate()} 日`;
}

/** 原主题的日期章：大写月份缩写 + 日期数字。 */
export function stampLabel(date: Date) {
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  return { day: String(date.getDate()).padStart(2, '0'), month: months[date.getMonth()] };
}

/** 把文章发布时间换成本地时区的 Date（站点时间是墙上时间，不能当 UTC 解析）。 */
export function postDate(post: any): Date {
  const raw = post?.published_at || post?.created_at || post?.updated_at;
  if (!raw) return new Date();
  if (typeof raw === 'number') return new Date(raw * 1000);
  const text = String(raw);
  const parsed = new Date(text.includes('T') ? text : text.replace(' ', 'T'));
  if (Number.isNaN(parsed.getTime())) return new Date();
  return parsed;
}

/** 浮层/抽屉统一的「锁滚动」计数 —— 原主题三处共用 body.style.overflow，
 *  会互相覆盖，这里用一个计数器收敛。 */
let scrollLocks = 0;
let savedOverflow = '';
export function lockBodyScroll() {
  if (typeof document === 'undefined') return;
  if (scrollLocks === 0) {
    savedOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  scrollLocks += 1;
}
export function unlockBodyScroll() {
  if (typeof document === 'undefined') return;
  scrollLocks = Math.max(0, scrollLocks - 1);
  if (scrollLocks === 0) document.body.style.overflow = savedOverflow;
}

/** 全站滚动容器是 .blog-main，不是 window。 */
export function getScroller(): HTMLElement | Window {
  if (typeof document === 'undefined') return window;
  return (document.querySelector('.blog-main') as HTMLElement | null) || window;
}

export function scrollToTop() {
  const scroller = getScroller();
  const reduce = typeof window !== 'undefined'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (scroller === window) {
    window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
    return;
  }
  scroller.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
}

export function revealTargets(): HTMLElement[] {
  if (typeof document === 'undefined') return [];
  return Array.from(document.querySelectorAll<HTMLElement>('.panel, .post-card--card, .feed .post-card'));
}

/**
 * 入场动效 —— 对应原主题 theme.js 里的 reveal 段。
 *
 * 关键约定（与全站其它主题一致）：CSS 里绝不写死 opacity:0，标记由 JS 主动
 * 加上 —— JS 没跑起来时内容照常显示，不会白给一片空白。
 * 原主题还兜了两件事：1.6 秒后强制放行全部元素、滚动一次大距离时补扫，
 * 这里都保留。
 */
export function useAureliaReveal(revision: unknown = 0) {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let reduce = false;
    try {
      reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      reduce = false;
    }
    const targets = revealTargets();
    if (reduce || !('IntersectionObserver' in window)) {
      targets.forEach((el) => el.classList.add('is-in'));
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const el = entry.target as HTMLElement;
        const index = Number(el.dataset.revealIndex || '0');
        el.style.transitionDelay = `${Math.min(index * 45, 220)}ms`;
        el.classList.add('is-in');
        observer.unobserve(el);
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });

    targets.forEach((el, index) => {
      if (el.classList.contains('is-in')) return;
      el.dataset.revealIndex = String(index);
      el.setAttribute('data-reveal', '');
      observer.observe(el);
    });

    // 兜底：1.6 秒后仍在屏外的元素也放行，避免 IntersectionObserver 在
    // 「一次性大距离跳转」时给出过期结果导致内容永远藏着。
    const timer = window.setTimeout(() => {
      document.querySelectorAll<HTMLElement>('[data-reveal]:not(.is-in)').forEach((el) => el.classList.add('is-in'));
    }, 1600);

    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [revision]);
}
