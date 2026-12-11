'use client';

/**
 * Aurelia · 琉璃 —— 顶栏
 *
 * 对应原主题 header.php 的 <header class="topbar">：
 * 左侧是双行站点标识（站名 + 副标题），右侧是搜索药丸与账户菜单。
 */

import { useEffect, useRef, useState } from 'react';
import AppLink from '@/components/AppLink';
import { useAuthStore } from '@/lib/store';
import { useThemeContext } from '@/lib/theme-context';
import { Icon, openAureliaPanel } from './aurelia-shared';

export default function Topbar() {
  const ctx = useThemeContext();
  const user = useAuthStore((state) => state.user);
  const logout = useAuthStore((state) => state.logout);
  const [hydrated, setHydrated] = useState(false);
  const [open, setOpen] = useState(false);
  const [stuck, setStuck] = useState(false);
  const accountRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setHydrated(true);
  }, []);

  // 吸顶：滚过 18px 给顶栏加毛玻璃底（对应原主题 .topbar.is-stuck）。
  useEffect(() => {
    const scroller = document.querySelector('.blog-main') as HTMLElement | null;
    const read = () => {
      const top = scroller ? scroller.scrollTop : window.scrollY;
      setStuck(top > 18);
    };
    read();
    const target: EventTarget = scroller || window;
    target.addEventListener('scroll', read, { passive: true });
    return () => target.removeEventListener('scroll', read);
  }, []);

  // 点击外部 / Esc 关闭账户菜单。
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!accountRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const name = user?.nickname || user?.username || '博主';
  const avatar = user?.avatar || '';

  return (
    <header className={`topbar${stuck ? ' is-stuck' : ''}`}>
      <div className="topbar__brand">
        <AppLink href="/" className="brand" rel="home">
          <span className="brand__name">{ctx.site?.title || 'Utterlog'}</span>
          {ctx.site?.subtitle ? <span className="brand__tagline">{ctx.site.subtitle}</span> : null}
        </AppLink>
      </div>

      <div className="topbar__actions">
        <button className="pill pill--ghost topbar__search" type="button" data-search-open onClick={() => openAureliaPanel('search')}>
          <Icon name="search" size={16} />
          <span className="pill__text">搜索站点</span>
          <kbd className="pill__kbd">/</kbd>
        </button>

        {!hydrated ? null : user ? (
          <div className={`account${open ? ' is-open' : ''}`} ref={accountRef} data-dropdown>
            <button
              className="account__trigger"
              type="button"
              aria-haspopup="menu"
              aria-expanded={open}
              aria-label="账户菜单"
              onClick={() => setOpen((value) => !value)}
            >
              <span className="account__avatar">
                {avatar ? <img className="account__img" src={avatar} alt="" /> : null}
                <span className="account__initial" aria-hidden="true">{name.slice(0, 1)}</span>
              </span>
              <span className="account__name">{name}</span>
              <Icon name="chevron-d" size={15} className="account__caret" />
            </button>

            <div className="account__menu" role="menu">
              <p className="account__meta">
                <span className="account__meta-name">{name}</span>
                {user?.email ? <span className="account__meta-mail">{user.email}</span> : null}
              </p>
              <p className="account__note">
                {user?.role === 'admin' ? '管理员' : '读者'}账户 ·{' '}
                <AppLink href="/admin">进入仪表盘</AppLink>
              </p>
              <AppLink href="/admin" className="account__item" role="menuitem">
                <Icon name="dashboard" size={19} />
                <span>后台管理</span>
                <Icon name="chevron" size={14} className="account__item-arrow" />
              </AppLink>
              <div className="account__divider" role="separator" />
              <button
                className="account__item account__item--quiet"
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  logout();
                }}
              >
                <Icon name="logout" size={19} />
                <span>退出登录</span>
                <Icon name="chevron" size={14} className="account__item-arrow" />
              </button>
            </div>
          </div>
        ) : (
          <AppLink href="/login?next=/admin" className="pill pill--solid topbar__login">
            <Icon name="user" size={17} />
            <span>登录</span>
          </AppLink>
        )}
      </div>
    </header>
  );
}
