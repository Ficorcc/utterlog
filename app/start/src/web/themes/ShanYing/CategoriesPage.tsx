'use client';

/** ShanYing · 分类总览 */

import Link from '@/components/AppLink';
import PageTitle from '@/components/blog/PageTitle';
import { renderCatIcon } from './shanying-shared';

export default function CategoriesPage({ categories = [] }: { categories?: any[] }) {
  const total = categories.reduce((sum: number, item: any) => sum + (item.count || 0), 0);

  return (
    <div className="sy-archive">
      {/* 走全站统一的页标题规格：图标 + 标题在左，统计在右，底下一条线 */}
      <PageTitle
        title="分类"
        icon="fa-regular fa-folder"
        meta={
          <>
            <span className="blog-page-title-stat">
              <strong>{categories.length}</strong> 个分类
            </span>
            <span className="blog-page-title-stat">
              <strong>{total.toLocaleString()}</strong> 篇文章
            </span>
          </>
        }
      />

      <div className="sy-archive-cats">
        {categories.length === 0 && <p className="sy-archive-empty">还没有创建分类。</p>}
        {categories.map((category: any) => (
          <div className="sy-archive-cat" key={category.id}>
            <header>
              <Link prefetch={false} href={`/categories/${category.slug}`}>
                {renderCatIcon(category.icon, 18)}
                <span>{category.name}</span>
              </Link>
              <span>{category.count || 0} 篇</span>
            </header>
            <p>{category.description || `关于${category.name}的记录与分享。`}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
