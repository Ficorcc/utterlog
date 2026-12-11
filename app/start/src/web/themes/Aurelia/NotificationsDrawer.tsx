'use client';

/**
 * Aurelia · 琉璃 —— 通知抽屉
 *
 * 对应原主题 footer.php 的 #panel-notifications：左侧滑出的玻璃抽屉，
 * 列出近期发布的文章（原主题是 WP_Query 取 5 篇）。
 */

import { useEffect, useState } from 'react';
import AppLink from '@/components/AppLink';
import PostLink from '@/components/blog/PostLink';
import { AURELIA_PANEL_EVENT, Icon, lockBodyScroll, postDate, unlockBodyScroll, useRecentPosts } from './aurelia-shared';

export default function NotificationsDrawer() {
  const [open, setOpen] = useState(false);
  const recent = useRecentPosts(5);

  const close = () => {
    setOpen(false);
    unlockBodyScroll();
  };

  useEffect(() => {
    const onPanel = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail !== 'notifications') return;
      setOpen(true);
      lockBodyScroll();
    };
    window.addEventListener(AURELIA_PANEL_EVENT, onPanel);
    return () => window.removeEventListener(AURELIA_PANEL_EVENT, onPanel);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <aside
      className={`drawer${open ? ' is-open' : ''}`}
      id="panel-notifications"
      role="dialog"
      aria-modal="true"
      aria-labelledby="notify-title"
      hidden={!open}
    >
      <header className="drawer__head">
        <h2 className="drawer__title" id="notify-title">通知</h2>
        <button className="drawer__close" type="button" data-panel-close aria-label="关闭通知" onClick={close}>
          <Icon name="close" size={20} />
        </button>
      </header>

      <div className="drawer__tabs">
        <span className="tab-pill">
          <Icon name="layers" size={16} />
          所有活动
        </span>
      </div>

      <div className="drawer__body">
        {recent.length ? (
          <ul className="notify-list">
            {recent.map((post) => (
              <li className="notify-list__item" key={post.id}>
                <PostLink post={{ id: post.id, slug: post.slug, title: post.title, published_at: post.published_at }}>
                  <span className="notify-list__dot" aria-hidden="true" />
                  <span className="notify-list__body">
                    <span className="notify-list__title">{post.title}</span>
                    <span className="notify-list__meta">
                      {postDate(post).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })}
                      {post.categories?.length ? ` · ${post.categories.map((c: any) => c.name).join('、')}` : ''}
                    </span>
                  </span>
                  <Icon name="chevron" size={15} className="notify-list__arrow" />
                </PostLink>
              </li>
            ))}
          </ul>
        ) : (
          <div className="empty-state">
            <Icon name="bell" size={34} />
            <strong>这里还没有消息</strong>
            <p>活动会在发生时自动显示在这里。</p>
          </div>
        )}
      </div>

      <footer className="drawer__foot">
        <span>近 14 天更新会点亮角标</span>
        <AppLink href="/archives" className="panel__link">
          全部文章
          <Icon name="arrow" size={14} />
        </AppLink>
      </footer>
    </aside>
  );
}
