'use client';

/**
 * Aurelia · 琉璃 —— 分类页
 *
 * 结构与归档页一致，只是标题换成当前分类。
 */

import { useThemeContext } from '@/lib/theme-context';
import PageHead from './PageHead';
import { CategoryFilter, ListTools, PostGrid } from './ArchivePage';

export default function CategoryPage({
  category,
  posts = [],
  categories = [],
  page = 1,
  totalPages = 1,
}: {
  category?: any;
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
        eyebrow="分类"
        title={category?.name || '分类'}
        lede={category?.description || `共 ${posts.length} 篇`}
        bar={
          <>
            <CategoryFilter categories={list} current={category?.slug} />
            <ListTools />
          </>
        }
      />
      <PostGrid posts={posts} page={page} totalPages={totalPages} basePath={`/categories/${encodeURIComponent(category?.slug || '')}`} />
    </div>
  );
}
