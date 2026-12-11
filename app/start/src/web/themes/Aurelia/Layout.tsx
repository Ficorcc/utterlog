'use client';

/**
 * Aurelia · 琉璃 —— 主题外壳
 *
 * 结构照搬 WordPress 主题的 header.php / footer.php：
 *   .app = 左侧竖栏（.rail）+ 右侧内容框（.frame）
 *   .frame 里依次是 滚动进度条 / 顶栏（.topbar）/ 正文（.main）/ 页脚（.footer）
 *
 * 与原主题的两处必要改动：
 *   1. 滚动容器 —— 原主题靠 window 滚动；Utterlog 全站滚动容器是 .blog-main
 *      （globals.css 把 html/body 锁成 100% 高），所以外壳套一层 .blog-main。
 *   2. 明暗模式属性 —— 原主题用 data-theme 表达明暗，与 Utterlog 的主题名冲突，
 *      改用 data-aurelia-mode，并在首帧之前用内联脚本落到 <html> 上（防闪烁）。
 */

import { useEffect, useState, type ReactNode } from 'react';
import { useThemeContext } from '@/lib/theme-context';
import Header from './Header';
import Topbar from './Topbar';
import Footer from './Footer';
import SearchOverlay from './SearchOverlay';
import SettingsSheet from './SettingsSheet';
import NotificationsDrawer from './NotificationsDrawer';
import { AURELIA_OPTION_KEYS, normalizeAureliaSurface } from '@shared/aurelia-theme';
import { getScroller, setAureliaAdminSurface, useAureliaReveal } from './aurelia-shared';

/**
 * 首帧内联脚本：把偏好写到 <html> 上，必须在首屏绘制前执行。
 *
 * surface 的默认值来自后台（customizer 的 aurelia_surface：访客首次进入时
 * 用哪种质感）—— 访客自己选过就按他选的走，没选过才用后台的默认值。
 */
function bootScript(adminSurface: string) {
  return `try{var p=JSON.parse(localStorage.getItem('aurelia-prefs')||'{}');
var r=document.documentElement;
var m=p.theme;if(m!=='light'&&m!=='dark'){m=window.matchMedia('(prefers-color-scheme: light)').matches?'light':'dark';}
r.setAttribute('data-aurelia-mode',m);
var s=p.surface||'${adminSurface}';
if(s!=='glass')r.setAttribute('data-surface',s);
if(p.glass&&p.glass!=='soft')r.setAttribute('data-glass',p.glass);
if(p.font&&p.font!=='regular')r.setAttribute('data-font',p.font);
if(p.width&&p.width!=='narrow')r.setAttribute('data-width',p.width);
if(p.rail==='open')r.setAttribute('data-rail','open');
}catch(e){}`;
}

/** 阅读进度条 —— 原主题 theme.js 的 onScroll 段。 */
function useReadingProgress() {
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    const scroller = getScroller();
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        const isWindow = scroller === window;
        // 单篇页按正文容器算，列表页按整页滚动比例算。
        const single = document.querySelector<HTMLElement>('[data-single]');
        if (single) {
          const rect = single.getBoundingClientRect();
          const viewport = window.innerHeight;
          const ratio = Math.max(0, Math.min(1, (-rect.top + viewport * 0.35) / Math.max(1, rect.height - viewport * 0.35)));
          setProgress(ratio);
        } else {
          const max = isWindow
            ? Math.max(1, document.body.scrollHeight - window.innerHeight)
            : Math.max(1, (scroller as HTMLElement).scrollHeight - (scroller as HTMLElement).clientHeight);
          const current = isWindow ? window.scrollY : (scroller as HTMLElement).scrollTop;
          setProgress(Math.max(0, Math.min(1, current / max)));
        }
      });
    };
    onScroll();
    const target: EventTarget = scroller === window ? window : scroller;
    target.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      target.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, []);

  return progress;
}

export default function Layout({ children }: { children: ReactNode }) {
  const ctx = useThemeContext();
  const progress = useReadingProgress();
  useAureliaReveal();

  // 渲染期就写，不能放 useEffect：子组件（Header）里的 useAureliaPrefs 会先跑
  // 它的 effect，而子组件的 effect 早于父组件 —— 放 effect 里就晚了，
  // 首屏按后台默认值、hydration 之后又跳回访客自己的选择。
  const adminSurface = normalizeAureliaSurface(ctx.options?.[AURELIA_OPTION_KEYS.surface]);
  setAureliaAdminSurface(adminSurface);

  return (
    <div className="blog-shell au-theme">
      <script dangerouslySetInnerHTML={{ __html: bootScript(adminSurface) }} />
      <div className="scene" aria-hidden="true">
        <span className="scene__orb scene__orb--amber" />
        <span className="scene__orb scene__orb--moss" />
        <span className="scene__orb scene__orb--rose" />
        <span className="scene__grain" />
      </div>

      <a className="skip-link" href="#main">跳到主要内容</a>

      <div className="blog-main au-main">
        <div className="app">
          <Header />

          <div className="frame">
            <span
              className={`progress-bar${progress > 0.01 && progress < 0.999 ? ' is-active' : ''}`}
              data-progress
              aria-hidden="true"
              style={{ transform: `scaleX(${progress})` }}
            />
            <Topbar />
            <main className="main" id="main">{children}</main>
            <Footer />
          </div>
        </div>
      </div>

      <div className="scrim" data-scrim hidden />
      <SearchOverlay />
      <SettingsSheet />
      <NotificationsDrawer />
    </div>
  );
}

