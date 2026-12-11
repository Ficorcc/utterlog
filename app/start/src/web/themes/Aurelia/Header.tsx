'use client';

/**
 * Aurelia · 琉璃 —— 左侧竖栏
 *
 * 对应原主题 header.php 的 <aside class="rail">：
 *   顶部：站点徽记 + 站名 + 展开/收起按钮
 *   中部：垂直导航（只显示图标，展开后显示文字；子菜单二级）
 *   底部：通知 / 日夜模式 / 页面设置 三个工具 + 站点签名
 *
 * 菜单来源：后台「菜单」页里位置为 header 的菜单（ctx.menus.header）。
 * 没有配置时用兜底导航（原主题也是这个行为：首页 / 文章 / 页面 / 搜索）。
 */

import { useMemo, useRef } from 'react';
import AppLink from '@/components/AppLink';
import { usePathname } from '@/lib/navigation';
import { useThemeContext } from '@/lib/theme-context';
import {
  Icon,
  countFresh,
  openAureliaPanel,
  useAureliaPrefs,
  useRecentPosts,
} from './aurelia-shared';

/** 兜底导航的图标顺序 —— 与原主题的 $rail_icons 一致。 */
const RAIL_ICONS = ['home', 'book', 'grid', 'tag', 'clock', 'layers'];

type RailItem = {
  href: string;
  label: string;
  icon?: string;
  children?: { href: string; label: string }[];
};

const FALLBACK_ITEMS: RailItem[] = [
  { href: '/', label: '首页', icon: 'home' },
  { href: '/archives', label: '文章', icon: 'book' },
  { href: '/categories', label: '分类', icon: 'grid' },
  { href: '/tags', label: '标签', icon: 'tag' },
  { href: '/about', label: '关于', icon: 'user' },
];

export default function Header() {
  const ctx = useThemeContext();
  const pathname = usePathname();
  const { prefs, update } = useAureliaPrefs();
  const recent = useRecentPosts(10);
  const pingRef = useRef<HTMLButtonElement | null>(null);

  const items = useMemo<RailItem[]>(() => {
    const menu = ctx.menus?.header || [];
    if (!menu.length) return FALLBACK_ITEMS;
    return menu.map((entry, index) => ({
      href: entry.href || '/',
      label: entry.label || '未命名',
      icon: entry.icon || RAIL_ICONS[index % RAIL_ICONS.length],
      children: (entry.children || []).map((child) => ({
        href: child.href || '/',
        label: child.label || '未命名',
      })),
    }));
  }, [ctx.menus]);

  const fresh = countFresh(recent);
  const railOpen = prefs.rail === 'open';

  const isActive = (href: string) => {
    if (!href) return false;
    if (href === '/') return pathname === '/';
    return pathname === href || pathname.startsWith(`${href}/`);
  };

  const toggleMode = () => {
    const current = document.documentElement.getAttribute('data-aurelia-mode') === 'light' ? 'light' : 'dark';
    update({ theme: current === 'light' ? 'dark' : 'light' });
  };

  const ping = () => {
    const node = pingRef.current;
    if (!node) return;
    node.classList.remove('is-ping');
    // 强制回流后重放动画
    void node.offsetWidth;
    node.classList.add('is-ping');
    window.setTimeout(() => node.classList.remove('is-ping'), 680);
  };

  return (
    <aside className="rail" id="rail">
      <div className="rail__top">
        <AppLink href="/" className="rail__brand" aria-label={ctx.site?.title || '首页'}>
          <span className="rail__logo">
            {ctx.site?.logo ? (
              <img src={ctx.site.logo} alt="" />
            ) : (
              <span className="rail__monogram" aria-hidden="true">
                {(ctx.site?.title || 'A').slice(0, 1)}
              </span>
            )}
          </span>
          <span className="rail__wordmark">{ctx.site?.title || 'Utterlog'}</span>
        </AppLink>
        <button
          className="rail__expand"
          type="button"
          data-rail-toggle
          aria-expanded={railOpen}
          aria-controls="rail"
          aria-label={railOpen ? '收起导航栏' : '展开导航栏'}
          onClick={() => update({ rail: railOpen ? 'closed' : 'open' })}
        >
          <Icon name="expand" size={16} />
          <span className="screen-reader-text">展开导航栏</span>
        </button>
      </div>

      <nav className="rail__nav" aria-label="主导航">
        <p className="rail__caption">导航</p>
        <ul className="rail__menu">
          {items.map((item, index) => {
            const active = isActive(item.href);
            const icon = item.icon && item.icon.includes('fa-')
              ? <i className={`${item.icon} rail__icon`} aria-hidden="true" />
              : <Icon name={RAIL_ICONS[index % RAIL_ICONS.length]} size={21} className="rail__icon" />;
            return (
              <li className={`rail__item${active ? ' is-active' : ''}`} key={`${item.href}-${index}`}>
                <AppLink href={item.href} className="rail__link" onPointerDown={ping}>
                  {icon}
                  <span className="rail__label">{item.label}</span>
                </AppLink>
                {item.children?.length ? (
                  <div className="rail__subwrap">
                    <ul className="rail__submenu">
                      {item.children.map((child, childIndex) => (
                        <li className="rail__item" key={`${child.href}-${childIndex}`}>
                          <AppLink href={child.href} className="rail__link">
                            <span className="rail__label">{child.label}</span>
                          </AppLink>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
        <p className="rail__hint">按 / 快速搜索 · 底部齿轮调整界面</p>
      </nav>

      <div className="rail__bottom">
        <button
          className="rail__action"
          type="button"
          data-panel-open="notifications"
          aria-haspopup="dialog"
          onClick={() => openAureliaPanel('notifications')}
        >
          <span className="rail__action-icon">
            <Icon name="bell" size={21} />
            {fresh > 0 ? <span className="rail__badge">{fresh > 9 ? '9+' : fresh}</span> : null}
          </span>
          <span className="rail__label">通知</span>
        </button>

        <button className="rail__action" type="button" data-theme-toggle aria-pressed={false} onClick={toggleMode}>
          <span className="rail__action-icon">
            <Icon name="moon" size={20} className="icon--moon" />
            <Icon name="sun" size={20} className="icon--sun" />
          </span>
          <span className="rail__label">日夜模式</span>
        </button>

        <button
          className="rail__action"
          type="button"
          data-panel-open="settings"
          aria-haspopup="dialog"
          onClick={() => openAureliaPanel('settings')}
        >
          <span className="rail__action-icon"><Icon name="settings" size={21} /></span>
          <span className="rail__label">页面设置</span>
        </button>

        <div className="rail__signature" aria-hidden="true">
          <span className="rail__signature-mark">{(ctx.site?.title || 'A').slice(0, 1)}</span>
          <span className="rail__signature-text">{new Date().getFullYear()} · {ctx.site?.title || 'Utterlog'}</span>
        </div>
      </div>
    </aside>
  );
}
