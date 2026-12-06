'use client';

/** ShanYing · 标签总览 */

import Link from '@/components/AppLink';
import PageTitle from '@/components/blog/PageTitle';

export default function TagsPage({ tags = [] }: { tags?: any[] }) {
  const sorted = [...tags].sort((a: any, b: any) => (b.count || 0) - (a.count || 0));

  return (
    <div className="sy-archive">
      {/* 走全站统一的页标题规格：图标 + 标题在左，统计在右，底下一条线 */}
      <PageTitle
        title="标签"
        icon="fa-regular fa-hashtag"
        meta={
          <span className="blog-page-title-stat">
            <strong>{sorted.length}</strong> 个标签
          </span>
        }
      />

      <div className="sy-archive-tags sy-archive-tags--large">
        {sorted.length === 0 && <p className="sy-archive-empty">还没有创建标签。</p>}
        {sorted.map((tag: any) => (
          <Link prefetch={false} key={tag.id} href={`/tags/${tag.slug}`}>
            #{tag.name}
            <sup>{tag.count || 0}</sup>
          </Link>
        ))}
      </div>
    </div>
  );
}
