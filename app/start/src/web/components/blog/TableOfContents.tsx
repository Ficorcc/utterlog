'use client';

import './toc-styles.css';
import { useEffect, useState, useCallback } from 'react';

interface TocItem {
  id: string;
  text: string;
  level: number;
}

/**
 * 移动端抽屉目录的「契约」。
 *
 * 抽屉要跟主题的 Header 联动：Header 派一个事件来开合抽屉，目录组件把
 * 「这篇文章有没有目录」回报给 Header，Header 据此决定底栏的目录按钮要不要
 * 显示。这套约定是主题私有的（类名、事件名、dataset 键各不相同），所以由
 * 主题把它声明出来，共享组件照着渲染 —— 共享组件本身不认识任何具体主题。
 */
export interface MobileTocContract {
  /** 抽屉各元素的类名前缀，如 'azure-mobile-toc' → '-layer' / '-panel' / '-list' / '-item' */
  classPrefix: string;
  /** 抽屉打开时挂到 <html> 上的类名 */
  rootOpenClass: string;
  /** 「有没有目录」的标记键，写在 <html> 的 dataset 上 */
  availabilityDatasetKey: string;
  /** 回报目录可用性的事件名 */
  availabilityEvent: string;
  /** 开合抽屉的事件名 */
  toggleEvent: string;
  /** 关闭抽屉的事件名 */
  closeEvent: string;
}

export interface TableOfContentsProps {
  content: string;
  /** 'mobile' 渲染抽屉版目录，需要同时给出 mobileDrawer 契约 */
  variant?: 'desktop' | 'mobile';
  /** 移动端抽屉契约 —— 只有 variant='mobile' 时才用得上 */
  mobileDrawer?: MobileTocContract;
}

const CONTAINER_SCROLL_OFFSET = 24;
const WINDOW_SCROLL_OFFSET = 88;

/**
 * 把同一帧内的多次调用合并成一次执行。
 *
 * 滚动事件的触发频率远高于渲染帧率：一帧里可能连着触发十几次回调。
 * 不合并的话，每次回调都要对全部标题读一遍布局（getBoundingClientRect），
 * 长文（标题多）上就是掉帧。合并之后，一帧最多算一次 active 项。
 *
 * 单独导出是为了能脱离 DOM 单测这个合并行为。
 */
export function createRafThrottle(run: () => void) {
  let frame = 0;
  return {
    /** 请求执行一次；同一帧内重复调用只会排一次。 */
    trigger() {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        run();
      });
    },
    /** 卸载时把还没跑的那一帧撤掉，避免对已卸载的 DOM 调 setState。 */
    cancel() {
      if (!frame) return;
      cancelAnimationFrame(frame);
      frame = 0;
    },
  };
}

/**
 * 滚动位置没变就不必重算 active 项。
 *
 * 滚动事件偶尔会在同一个位置反复触发（惯性滚动到底、容器高度变化），
 * 这时重算只是白读一遍布局。resize 会让标题的视口坐标整体变化，
 * 所以那条路径要强制重算。
 */
export function shouldRecomputeActive(lastPosition: number | null, position: number, force = false) {
  return force || lastPosition === null || lastPosition !== position;
}

export default function TableOfContents({ content, variant = 'desktop', mobileDrawer }: TableOfContentsProps) {
  const [headings, setHeadings] = useState<TocItem[]>([]);
  const [activeId, setActiveId] = useState('');
  const [mobileOpen, setMobileOpen] = useState(false);
  // 契约对象由主题在模块级定义（引用稳定），effect 依赖它不会每次渲染都重跑。
  const contract = variant === 'mobile' ? mobileDrawer : undefined;

  // Read headings from rendered DOM — guarantees id match with rehype-slug
  useEffect(() => {
    // Wait for content to render
    const timer = setTimeout(() => {
      const prose = document.querySelector('.blog-prose');
      if (!prose) return;

      const els = prose.querySelectorAll('h1[id], h2[id], h3[id]');
      const items: TocItem[] = [];
      els.forEach((el) => {
        const level = parseInt(el.tagName[1]);
        items.push({
          id: el.id,
          text: el.textContent || '',
          level,
        });
      });
      setHeadings(items);
    }, 100);

    return () => clearTimeout(timer);
  }, [content]);

  // 获取实际滚动容器（可能是 window 或 .blog-main）
  const getScrollContainer = useCallback((): HTMLElement | null => {
    const main = document.querySelector('.blog-main') as HTMLElement | null;
    if (main && main.scrollHeight > main.clientHeight) return main;
    return null; // 用 window
  }, []);

  const getScrollOffset = useCallback((container: HTMLElement | null) => {
    return container ? CONTAINER_SCROLL_OFFSET : WINDOW_SCROLL_OFFSET;
  }, []);

  // Scroll spy
  useEffect(() => {
    if (headings.length === 0) return;

    const container = getScrollContainer();
    const headingEls = headings
      .map(({ id }) => document.getElementById(id))
      .filter((el): el is HTMLElement => Boolean(el));

    if (headingEls.length === 0) return;

    // 上次算出来的滚动位置与 active 项 —— 两者都没变就不碰 DOM、不 setState
    let lastPosition: number | null = null;
    let lastActiveId = '';

    const computeActive = (force = false) => {
      const position = container ? container.scrollTop : window.scrollY;
      if (!shouldRecomputeActive(lastPosition, position, force)) return;
      lastPosition = position;

      const rootTop = container ? container.getBoundingClientRect().top : 0;
      const activeLine = rootTop + getScrollOffset(container) + 4;
      let currentId = headingEls[0].id;

      for (const el of headingEls) {
        if (el.getBoundingClientRect().top <= activeLine) {
          currentId = el.id;
        } else {
          break;
        }
      }

      // active 项没变就不重渲染（变了才 setState）
      if (currentId === lastActiveId) return;
      lastActiveId = currentId;
      setActiveId(prev => (prev === currentId ? prev : currentId));
    };

    // 滚动事件一帧内可能来很多次，用 rAF 合并成一帧算一次
    const throttle = createRafThrottle(() => computeActive());
    const onResize = () => computeActive(true);

    const scrollTarget: HTMLElement | Window = container || window;
    computeActive(true);
    scrollTarget.addEventListener('scroll', throttle.trigger, { passive: true });
    window.addEventListener('resize', onResize);

    return () => {
      throttle.cancel();
      scrollTarget.removeEventListener('scroll', throttle.trigger);
      window.removeEventListener('resize', onResize);
    };
  }, [headings, getScrollContainer, getScrollOffset]);

  const scrollTo = useCallback((id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    const container = getScrollContainer();
    const offset = getScrollOffset(container);
    if (container) {
      // 计算元素相对于滚动容器的真实偏移
      const elRect = el.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      const y = container.scrollTop + (elRect.top - containerRect.top) - offset;
      container.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    } else {
      const y = el.getBoundingClientRect().top + window.scrollY - offset;
      window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    }
  }, [getScrollContainer, getScrollOffset]);

  // 抽屉版目录：把「这篇文章有没有目录」回报给主题 Header，
  // Header 据此决定底栏的目录按钮显不显示。
  useEffect(() => {
    if (!contract) return;
    const available = headings.length >= 2;
    document.documentElement.dataset[contract.availabilityDatasetKey] = available ? 'true' : 'false';
    window.dispatchEvent(new CustomEvent(contract.availabilityEvent, { detail: { available } }));
    return () => {
      delete document.documentElement.dataset[contract.availabilityDatasetKey];
      window.dispatchEvent(new CustomEvent(contract.availabilityEvent, { detail: { available: false } }));
    };
  }, [headings.length, contract]);

  // 抽屉版目录：接主题的开合事件。
  useEffect(() => {
    if (!contract) return;
    const toggle = () => setMobileOpen(open => !open);
    const close = () => setMobileOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener(contract.toggleEvent, toggle);
    window.addEventListener(contract.closeEvent, close);
    document.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener(contract.toggleEvent, toggle);
      window.removeEventListener(contract.closeEvent, close);
      document.removeEventListener('keydown', onKey);
    };
  }, [contract]);

  // 抽屉版目录：打开时给 <html> 挂一个类，主题靠它把正文推开。
  useEffect(() => {
    if (!contract) return;
    document.documentElement.classList.toggle(contract.rootOpenClass, mobileOpen);
    return () => document.documentElement.classList.remove(contract.rootOpenClass);
  }, [mobileOpen, contract]);

  // 滚动 20% 显示，滚到评论区消失
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const container = getScrollContainer();
    const handleScroll = () => {
      const scrollTop = container ? container.scrollTop : window.scrollY;
      const totalHeight = container ? container.scrollHeight - container.clientHeight : document.documentElement.scrollHeight - window.innerHeight;
      const pct = totalHeight > 0 ? scrollTop / totalHeight : 0;
      const showStart = pct >= 0.1;

      // 文章导航区（评论上方）进入视口时隐藏
      const navEl = document.querySelector('.post-nav-section');
      let hitComment = false;
      if (navEl) {
        const rect = navEl.getBoundingClientRect();
        const viewportH = container ? container.clientHeight : window.innerHeight;
        const viewportTop = container ? container.getBoundingClientRect().top : 0;
        hitComment = rect.top < viewportTop + viewportH * 0.5;
      }

      setVisible(showStart && !hitComment);
    };
    const el = container || window;
    el.addEventListener('scroll', handleScroll, { passive: true });
    handleScroll();
    return () => el.removeEventListener('scroll', handleScroll);
  }, [getScrollContainer]);

  if (headings.length < 2) return null;

  // 抽屉版目录 —— 结构按契约里的类名渲染，主题自己决定长什么样。
  if (variant === 'mobile') {
    if (!contract) return null;
    const p = contract.classPrefix;
    return (
      <div className={`${p}-layer${mobileOpen ? ' open' : ''}`} aria-hidden={!mobileOpen}>
        <button type="button" className={`${p}-backdrop`} aria-label="关闭目录" onClick={() => setMobileOpen(false)} />
        <nav className={`${p}-panel`} aria-label="文章目录">
          <div className={`${p}-header`}>
            <span>
              <i className="fa-sharp fa-light fa-list-tree" aria-hidden="true" />
              目录
            </span>
            <button type="button" aria-label="关闭目录" onClick={() => setMobileOpen(false)}>
              <i className="fa-regular fa-xmark" aria-hidden="true" />
            </button>
          </div>
          <ul className={`${p}-list`}>
            {headings.map((item) => (
              <li key={item.id}>
                <a
                  href={`#${item.id}`}
                  onClick={(e) => {
                    e.preventDefault();
                    scrollTo(item.id);
                    setMobileOpen(false);
                  }}
                  className={`${p}-item${activeId === item.id ? ' active' : ''}`}
                  title={item.text}
                  style={{ paddingLeft: `${10 + (item.level - 1) * 14}px` }}
                >
                  {item.text}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    );
  }

  return (
    <nav className="blog-toc" style={{ position: 'sticky', top: '2.5rem', opacity: visible ? 1 : 0, pointerEvents: visible ? 'auto' : 'none', transition: 'opacity 0.3s' }}>
      <div className="blog-toc-header">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/>
          <line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>
        </svg>
        <span>目录</span>
      </div>
      <ul className="blog-toc-list">
        {headings.map((item) => (
          <li key={item.id}>
            <a
              href={`#${item.id}`}
              onClick={(e) => { e.preventDefault(); scrollTo(item.id); }}
              className={`blog-toc-item${activeId === item.id ? ' active' : ''}`}
              // 窄侧栏里长标题会被省略号截断，悬浮给完整的
              title={item.text}
              // 16px 基准让文字和左侧竖线之间留出空隙 —— 只写 (level-1)*14
              // 的话 H2 算出 0，会把 toc-styles.css 的 padding-left 覆盖掉
              style={{ paddingLeft: `${16 + (item.level - 1) * 14}px` }}
            >
              {item.text}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
