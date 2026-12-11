'use client';

/**
 * Aurelia · 琉璃 —— 页脚
 *
 * 对应原主题 footer.php 的 <footer class="footer">：一行版权 + 一组链接 +
 * 回到顶部按钮。
 */

import { useEffect, useState } from 'react';
import AppLink from '@/components/AppLink';
import { useAuthStore } from '@/lib/store';
import { useThemeContext } from '@/lib/theme-context';
import { aureliaCopy } from '@shared/aurelia-theme';
import { Icon, scrollToTop } from './aurelia-shared';

export default function Footer() {
  const ctx = useThemeContext();
  const user = useAuthStore((state) => state.user);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setHydrated(true);
  }, []);

  const menu = ctx.menus?.footer || [];
  const year = new Date().getFullYear();
  // 页脚署名：留空不是「没有版权行」，而是「用默认版权行」—— 与原主题一致。
  const footerNote = aureliaCopy(ctx.options).footerNote;

  return (
    <footer className="footer">
      <p className="footer__note">
        {footerNote || `© ${year} ${ctx.site?.title || 'Utterlog'} · 由 Aurelia 主题呈现`}
      </p>

      {menu.length ? (
        <ul className="footer__menu">
          {menu.map((item, index) => (
            <li key={`${item.href}-${index}`}>
              <AppLink href={item.href}>{item.label}</AppLink>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="footer__menu">
          <li><AppLink href="/">首页</AppLink></li>
          <li><AppLink href="/feed">RSS</AppLink></li>
          {hydrated && user ? <li><AppLink href="/admin">后台</AppLink></li> : null}
        </ul>
      )}

      <button className="footer__top" type="button" data-scroll-top onClick={scrollToTop}>
        <Icon name="arrow-up" size={15} />
        <span>回到顶部</span>
      </button>
    </footer>
  );
}
