/**
 * Theme System — Dynamic theme loading and management
 *
 * Built-in theme source lives in app/web/themes/{ThemeName}/ and is statically
 * imported for TanStack Start SSR. Runtime-uploaded theme packages live in the API
 * container under content/themes/{ThemeName}/; their public assets are served
 * from /themes/{ThemeName}/...
 *
 * Active theme is stored in the database options table (key: "active_theme")
 */

export interface MenuPosition {
  key: string;
  label: string;
  description?: string;
}

export interface ThemeManifest {
  name: string;
  version: string;
  description: string;
  author: string;
  screenshot?: string;
  colors?: {
    primary?: string;
    background?: string;
  };
  layout?: {
    maxWidth?: string;
    headerStyle?: string;
  };
  menuPositions?: MenuPosition[];
  features?: string[];
}

// Built-in blog themes rendered by TanStack Start.
import { lazy, type ComponentType, type LazyExoticComponent, type ReactNode } from 'react';
import {
  DEFAULT_BLOG_THEME,
  blogThemeAccentAttr,
  normalizeThemeName,
  resolveBlogTheme,
  type BlogThemeAccent,
} from '@shared/blog-theme';
import AzureManifest from '@/themes/Azure/theme.json';
import ShanYingManifest from '@/themes/ShanYing/theme.json';

type ThemeComponent<Props = any> = ComponentType<Props> | LazyExoticComponent<ComponentType<Props>>;

export interface ThemeComponents {
  HomePage: ThemeComponent;
  PostPage: ThemeComponent<{ post: any; options?: Record<string, string> }>;
  Layout: ThemeComponent<{ children: ReactNode }>;
  ArchivePage?: ThemeComponent;
  CategoryPage?: ThemeComponent;
  TagPage?: ThemeComponent;
  CategoriesPage?: ThemeComponent;
  TagsPage?: ThemeComponent;
  NotFoundPage?: ThemeComponent;
  DashboardPage?: ThemeComponent;
  GuestbookPage?: ThemeComponent<{ postId: number; commentCount: number; commentAuthors?: number; lastCommentAt?: number }>;
  /** 主题可以接管「关于」页；不提供时回落到应用层默认的 AboutContent。 */
  AboutPage?: ThemeComponent<{ recentPosts?: any[] }>;
  /** 主题可以接管「友链」页；不提供时回落到应用层默认的 LinksClient。 */
  LinksPage?: ThemeComponent<{ initialLinks?: any[]; initialOptions?: Record<string, string> }>;
  /**
   * 主题可以接管「朋友圈」页（友链动态聚合）。
   * 不提供时回落到应用层默认的 FriendsClient。
   */
  FriendsPage?: ThemeComponent<{ friends?: any[]; total?: number; withPosts?: number }>;
  /**
   * 主题可以接管「订阅」页。
   * 数据与朋友圈页同源（友链 + RSS 订阅），但订阅页不铺好友筛选标签栏。
   * 不提供时回落到应用层默认的 FeedsClient。
   */
  FeedsPage?: ThemeComponent<{ friends?: any[]; total?: number; withPosts?: number }>;
  /**
   * 主题可以接管「说说」页。
   * 不提供时回落到应用层默认的 MomentsClient（散落式瀑布）。
   */
  MomentsPage?: ThemeComponent<{ initialMoments?: any[] }>;
  /**
   * 主题可以接管「外链跳转确认」页（/go）。
   * 不提供时回落到应用层默认的确认页（用的是 ShanYing 的样式类）。
   */
  GoPage?: ThemeComponent<{
    target: URL | null;
    countdown: number;
    countdownTotal?: number;
    confirmed: boolean;
    onConfirm: () => void;
    onBack: () => void;
  }>;
}


/* 首屏组件的工厂函数。
   lazy() 与下面的预热表共用**同一份引用** —— 写成两处箭头函数的话，两边虽然
   import 的是同一个模块（浏览器会复用），但「同一份引用」这件事就没法保证，
   以后改名也容易只改一边、预热表悄悄指空。 */
const loadAzureLayout = () => import('@/themes/Azure/Layout');
const loadAzureHeader = () => import('@/themes/Azure/Header');
const loadAzureFooter = () => import('@/themes/Azure/Footer');
const loadAzureHome = () => import('@/themes/Azure/HomePage');

const loadShanYingLayout = () => import('@/themes/ShanYing/Layout');
const loadShanYingHeader = () => import('@/themes/ShanYing/Header');
const loadShanYingFooter = () => import('@/themes/ShanYing/Footer');
const loadShanYingHome = () => import('@/themes/ShanYing/HomePage');

const Azure: ThemeComponents = {
  Layout: lazy(loadAzureLayout),
  HomePage: lazy(loadAzureHome),
  PostPage: lazy(() => import('@/themes/Azure/PostPage')),
  GuestbookPage: lazy(() => import('@/themes/Azure/GuestbookPage')),
};




const ShanYing: ThemeComponents = {
  Layout: lazy(loadShanYingLayout),
  HomePage: lazy(loadShanYingHome),
  PostPage: lazy(() => import('@/themes/ShanYing/PostPage')),
  ArchivePage: lazy(() => import('@/themes/ShanYing/ArchivePage')),
  CategoryPage: lazy(() => import('@/themes/ShanYing/CategoryPage')),
  TagPage: lazy(() => import('@/themes/ShanYing/TagPage')),
  CategoriesPage: lazy(() => import('@/themes/ShanYing/CategoriesPage')),
  TagsPage: lazy(() => import('@/themes/ShanYing/TagsPage')),
  NotFoundPage: lazy(() => import('@/themes/ShanYing/NotFoundPage')),
  DashboardPage: lazy(() => import('@/themes/ShanYing/DashboardPage')),
  GuestbookPage: lazy(() => import('@/themes/ShanYing/GuestbookPage')),
};



/**
 * 首屏要预热的 chunk。
 *
 * 页头与页脚在**每一个**页面都要用（Layout 里静态 import 它们），Layout 本身
 * 是 Suspense 边界的直接子节点 —— 它没就位，hydration 期间整页被 fallback
 * 盖成空白。首页卡片只在首页用 —— 所以首页卡片按路径判断，不在首页就不预热
 * （白下 26KB）。
 */
const themeChunkFactories: Record<string, {
  Layout: () => Promise<unknown>;
  Header: () => Promise<unknown>;
  Footer: () => Promise<unknown>;
  Home: () => Promise<unknown>;
}> = {
  Azure: { Layout: loadAzureLayout, Header: loadAzureHeader, Footer: loadAzureFooter, Home: loadAzureHome },
  ShanYing: { Layout: loadShanYingLayout, Header: loadShanYingHeader, Footer: loadShanYingFooter, Home: loadShanYingHome },
};

/* ── 首屏预热：让激活主题的 chunk 与主 bundle 并行下载 ──────────────

   问题：Header / Footer / Layout / HomePage 都是 lazy()，而 SSR 的 HTML 里
   **没有**给它们的 modulepreload（实测线上 HTML 里 modulepreload 共 6 条，
   Layout/Header/Footer/HomePage 出现 0 次）。于是浏览器要等 React 渲染到这些
   lazy 组件、发现模块没加载，才去发请求 —— 网络时序上，这几个 chunk 的请求
   排在主 bundle **之后**。

   后果是 hydration 那一刻它们必然还没到，React 挂起，渲染
   StartThemeShell 里那个 `<main style={{minHeight:'100vh'}}/>` 的空白
   fallback —— **SSR 已经画好的整页内容被一块空白盖掉**，等 chunk 到了再画
   回来。用户看到的就是「首页初次加载，显示了又刷新」。

   这里在模块求值时（主 bundle 一执行就发生，早于 hydration）就把激活主题的
   首屏组件 import 掉。lazy() 与这里用的是**同一个工厂函数引用**，所以
   React 渲染时会复用同一个 in-flight promise，不会重复请求。

   主题名从 <html data-theme> 读 —— __root.tsx 在 SSR 时就写上了，模块求值
   时一定拿得到。

   ⚠️ 这里**只预热激活主题的 chunk**，不再兜底到别的主题。原来的写法是
   「active 查不到就退回默认主题那张表」，而默认主题正是 Azure —— 站点跑
   ShanYing 时这张表里没有它的表项，于是每个页面都白下 Azure 的四个 chunk
   （实测 54,598 字节：一行都用不上）。现在认不出主题就干脆不预热，
   绝不拿别的主题的 chunk 来凑。

   ⚠️ 这是**缩短**而不是**消除**挂起窗口：如果 chunk 还是没赶在 hydration
   之前到（弱网、大主题），照样会闪一下。要彻底消除得让 hydration 等这些
   模块，或者在 SSR HTML 里发 modulepreload —— 后者需要先在 vite.config 里
   打开 build.manifest 才拿得到带 hash 的文件名，是更大的改动。 */
if (typeof document !== 'undefined') {
  const active = normalizeThemeName(document.documentElement.dataset.theme || DEFAULT_BLOG_THEME);
  const chunks = themeChunkFactories[active];
  if (chunks) {
    // 发出去就不管了：失败不影响渲染，React 之后照常会自己再 import 一次。
    // Layout 无条件预热：它是 Suspense 边界的直接子节点，晚到一步就是
    // hydration 期间整页白屏（实测它原来排在 Header/Footer 之后才被拉）。
    void chunks.Layout().catch(() => {});
    void chunks.Header().catch(() => {});
    void chunks.Footer().catch(() => {});
    // 首页（含 /page/N 分页形态）才需要首页卡片那块 chunk。
    const path = window.location.pathname;
    if (path === '/' || /^\/page\/\d+$/.test(path)) void chunks.Home().catch(() => {});
  }
}

const themeRegistry: Record<string, ThemeComponents> = {
  Azure,
  ShanYing,
};

const manifestRegistry: Record<string, ThemeManifest> = {
  Azure: AzureManifest as ThemeManifest,
  ShanYing: ShanYingManifest as ThemeManifest,
};

export { DEFAULT_BLOG_THEME, blogThemeAccentAttr, normalizeThemeName, resolveBlogTheme, type BlogThemeAccent };

export function getThemeComponents(themeName: string): ThemeComponents {
  const name = normalizeThemeName(themeName);
  // 首屏 chunk 的并行预热在上面做完了（模块求值时触发），这里不再重复 import：
  // 原来这里单独给 ShanYing 首页补了一次 HomePage 的 import，现在预热表已经
  // 统一处理，而且它还漏了 /page/N 这种分页形态。
  return themeRegistry[name] || themeRegistry[DEFAULT_BLOG_THEME];
}

export function getThemeManifest(themeName: string): ThemeManifest {
  const name = normalizeThemeName(themeName);
  return manifestRegistry[name] || manifestRegistry[DEFAULT_BLOG_THEME];
}

export const DEFAULT_THEME = DEFAULT_BLOG_THEME;

export function getAvailableThemes(): string[] {
  return Object.keys(themeRegistry);
}
