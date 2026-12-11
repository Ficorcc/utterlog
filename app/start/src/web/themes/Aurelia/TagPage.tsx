'use client';

/**
 * Aurelia · 琉璃 —— 标签页
 *
 * 结构与归档页一致，只是标题换成当前标签。
 */

import { useThemeContext } from '@/lib/theme-context';
import PageHead from './PageHead';
import { CategoryFilter, ListTools, PostGrid } from './ArchivePage';

export default function TagPage({
  tag,
  posts = [],
  categories = [],
  page = 1,
  totalPages = 1,
}: {
  tag?: any;
  posts?: any[];
  categories?: any[];
  timeZone?: string;
  page?: number;
  totalPages?: number;
}) {
  const ctx = useThemeContext();
  const list = categories.length ? categories : (ctx.categories || []);

  return (
    <div className="grid grid--list">
      <PageHead
        eyebrow="标签"
        title={tag?.name ? `#${tag.name}` : '标签'}
        lede={`共 ${posts.length} 篇`}
        bar={
          <>
            <CategoryFilter categories={list} />
            <ListTools />
          </>
        }
      />
      <PostGrid posts={posts} page={page} totalPages={totalPages} basePath={`/tags/${encodeURIComponent(tag?.slug || '')}`} />
    </div>
  );
}
