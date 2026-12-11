'use client';

/**
 * Aurelia · 琉璃 —— 归档 / 分类 / 标签列表页
 *
 * 对应原主题 aurelia_archive_head() + index.php 的列表分支：
 * 大标题 + 说明 + 分类筛选条 + 右侧工具（订阅 / 搜索），下面是卡片网格。
 */

import { useMemo } from 'react';
import AppLink from '@/components/AppLink';
import { useThemeContext } from '@/lib/theme-context';
import PageHead from './PageHead';
import Pager from './Pager';
import { PostCardTile } from './PostCard';
import { aureliaCopy } from '@shared/aurelia-theme';
import { Icon, openAureliaPanel } from './aurelia-shared';

/** 分类筛选条 —— 原主题的 .chipbar。 */
export function CategoryFilter({ categories = [], current = '' }: { categories?: any[]; current?: string }) {
  const list = useMemo(
    () => [...(categories || [])]
      .filter((item: any) => Number(item.count || 0) > 0)
      .sort((a: any, b: any) => Number(b.count || 0) - Number(a.count || 0))
      .slice(0, 4),
    [categories],
  );
  return (
    <nav className="chipbar" aria-label="分类筛选">
      <AppLink href="/archives" className={current ? '' : 'is-active'}>全部</AppLink>
      {list.map((item: any) => (
        <AppLink
          href={`/categories/${encodeURIComponent(item.slug)}`}
          className={current === item.slug ? 'is-active' : ''}
          key={item.id}
        >
          {item.name}
        </AppLink>
      ))}
    </nav>
  );
}

/** 右侧工具：订阅 RSS + 搜索。 */
export function ListTools() {
  return (
    <div className="chipbar__tools">
      <AppLink href="/feed" className="tool-pill">
        <Icon name="mail" size={16} />
        订阅
      </AppLink>
      <button className="tool-pill tool-pill--icon" type="button" data-search-open aria-label="搜索" onClick={() => openAureliaPanel('search')}>
        <Icon name="search" size={17} />
      </button>
    </div>
  );
}

/** 卡片网格 + 分页 + 空状态 —— 三个列表页共用。 */
export function PostGrid({ posts = [], page = 1, totalPages = 1, basePath = '/archives' }: {
  posts?: any[];
  page?: number;
  totalPages?: number;
  basePath?: string;
}) {
  if (!posts.length) {
    return (
      <section className="panel panel--empty">
        <p className="eyebrow"><span>空</span></p>
        <h2 className="panel__empty-title">没有找到内容</h2>
        <p className="panel__empty-note">试试其他关键词，或者从最新文章开始读起。</p>
        <form className="panel__search" role="search" action="/search">
          <input type="search" name="q" placeholder="搜索…" aria-label="搜索" />
          <button className="pill pill--solid" type="submit">搜索</button>
        </form>
      </section>
    );
  }

  return (
    <>
      <div className="cards">
        {posts.map((post: any) => <PostCardTile post={post} key={post.id} />)}
      </div>
      <Pager currentPage={page} totalPages={totalPages} basePath={basePath} />
    </>
  );
}

export default function ArchivePage({
  posts = [],
  categories = [],
  stats = {},
  page = 1,
  totalPages = 1,
}: {
  posts?: any[];
  categories?: any[];
  tags?: any[];
  stats?: any;
  timeZone?: string;
  page?: number;
  totalPages?: number;
}) {
  const ctx = useThemeContext();
  const copy = aureliaCopy(ctx.options);
  const list = categories.length ? categories : (ctx.categories || []);
  const total = Number(stats?.post_count || ctx.archiveStats?.post_count || 0);

  return (
    <div className="grid grid--list">
      <PageHead
        eyebrow="文章"
        title={copy.blogTitle}
        lede={`${copy.blogNote} · 共 ${total} 篇`}
        bar={
          <>
            <CategoryFilter categories={list} />
            <ListTools />
          </>
        }
      />
      <PostGrid posts={posts} page={page} totalPages={totalPages} basePath="/archives" />
    </div>
  );
}
