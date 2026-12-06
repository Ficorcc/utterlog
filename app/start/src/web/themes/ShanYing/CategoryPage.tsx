'use client';

/** ShanYing · 分类页 */

import Link from '@/components/AppLink';
import PageTitle from '@/components/blog/PageTitle';
import PostCard from './PostCard';
import { renderCatIcon } from './shanying-shared';

export default function CategoryPage({
  category,
  posts = [],
}: {
  category: any;
  posts?: any[];
  timeZone?: string;
}) {
  const name = category?.name || '分类';
  const description = category?.description || `关于${name}的记录与分享。`;

  return (
    <div className="sy-taxonomy">
      {/* 走全站统一的页标题规格：图标 + 标题在左，统计在右，底下一条线。
          分类图标可能是内联 SVG / 图片 / 字体类名，用 iconNode 整块传进来。 */}
      <PageTitle
        title={name}
        iconNode={renderCatIcon(category?.icon, 24)}
        meta={
          <span className="blog-page-title-stat">
            <strong>{posts.length}</strong> 篇文章
          </span>
        }
      />

      <p className="sy-taxonomy-desc">{description}</p>

      <div className="sy-card-grid">
        {posts.length === 0 && (
          <p className="sy-archive-empty">
            这个分类还没有文章，去 <Link prefetch={false} href="/archives">归档</Link> 看看别的吧。
          </p>
        )}
        {posts.map((post: any, index: number) => (
          <PostCard key={post.id} post={post} index={index + 1} />
        ))}
      </div>
    </div>
  );
}
