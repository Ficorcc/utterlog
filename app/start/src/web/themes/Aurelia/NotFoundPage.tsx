'use client';

/**
 * Aurelia · 琉璃 —— 404
 *
 * 对应原主题 404.php：一条搜索框 + 两个出口 + 三条近期推荐。
 */

import { useEffect, useState } from 'react';
import AppLink from '@/components/AppLink';
import PageHead from './PageHead';
import { PostCardRow } from './PostCard';
import { Icon, openAureliaPanel } from './aurelia-shared';

export default function NotFoundPage() {
  const [recent, setRecent] = useState<any[]>([]);

  useEffect(() => {
    let alive = true;
    fetch('/api/v1/posts?per_page=3&order_by=published_at&order=desc', { cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload) => {
        const list = payload?.data;
        if (alive && Array.isArray(list)) setRecent(list);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  return (
    <div className="grid grid--list">
      <PageHead
        eyebrow="404"
        title="这条路径通向了一堵玻璃墙"
        lede="页面可能被移动或删除。试一次搜索，或者直接回到首页。"
        bar={
          <>
            <div className="chipbar">
              <span className="is-active">404</span>
            </div>
            <div className="chipbar__tools">
              <AppLink href="/" className="tool-pill">
                <Icon name="home" size={16} />
                回到首页
              </AppLink>
              <button className="tool-pill tool-pill--icon" type="button" data-search-open aria-label="搜索" onClick={() => openAureliaPanel('search')}>
                <Icon name="search" size={17} />
              </button>
            </div>
          </>
        }
      />

      <section className="panel panel--lost">
        <form className="panel__search" role="search" action="/search">
          <input type="search" name="q" placeholder="搜索站点…" aria-label="搜索" />
          <button className="pill pill--solid" type="submit">搜索</button>
        </form>

        <div className="lost__actions">
          <AppLink href="/" className="pill pill--ghost">
            <Icon name="home" size={16} />
            回到首页
          </AppLink>
          <AppLink href="/archives" className="pill pill--ghost">
            <Icon name="book" size={16} />
            浏览文章
          </AppLink>
        </div>
      </section>

      {recent.length ? (
        <section className="panel panel--feed">
          <header className="panel__head">
            <p className="eyebrow"><span>或许你想读</span></p>
          </header>
          <div className="feed">
            {recent.map((post) => <PostCardRow post={post} key={post.id} />)}
          </div>
        </section>
      ) : null}
    </div>
  );
}
