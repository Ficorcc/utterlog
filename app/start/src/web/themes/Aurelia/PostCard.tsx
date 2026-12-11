'use client';

/**
 * Aurelia · 琉璃 —— 文章卡片
 *
 * 对应原主题 aurelia_post_card()：两种形态
 *   row  —— 首页「最近更新」与 404 页的近期推荐（横向小卡）
 *   card —— 归档 / 分类 / 标签页的网格卡（封面 + 日期章）
 */

import PostLink from '@/components/blog/PostLink';
import { randomCoverUrl } from '@/lib/blog-image';
import { useThemeContext } from '@/lib/theme-context';
import { categoryOf, excerptOf, Icon, postDate, readingTime, stampLabel } from './aurelia-shared';

export function PostCardRow({ post }: { post: any }) {
  const ctx = useThemeContext();
  const category = categoryOf(post);
  const date = postDate(post);
  const cover = post?.cover_url || randomCoverUrl(post?.id, ctx.options);

  return (
    <article className="post-card post-card--row">
      <PostLink post={post} className="post-card__badge" aria-hidden="true" tabIndex={-1}>
        {cover ? (
          <img src={cover} alt="" loading="lazy" decoding="async" />
        ) : (
          <span aria-hidden="true">{(post?.title || '·').slice(0, 1)}</span>
        )}
      </PostLink>
      <div className="post-card__body">
        <h3 className="post-card__title">
          <PostLink post={post}>{post?.title}</PostLink>
        </h3>
        <p className="post-card__meta">
          <span>{category?.name || '未分类'}</span>
          <span className="dot" />
          <time dateTime={date.toISOString()}>
            {`${date.getMonth() + 1}.${String(date.getDate()).padStart(2, '0')}`}
          </time>
        </p>
      </div>
      <Icon name="arrow" size={16} className="post-card__go" />
    </article>
  );
}

export function PostCardTile({ post }: { post: any }) {
  const ctx = useThemeContext();
  const category = categoryOf(post);
  const date = postDate(post);
  const cover = post?.cover_url || randomCoverUrl(post?.id, ctx.options);
  const stamp = stampLabel(date);

  return (
    <article className="post-card post-card--card">
      <PostLink post={post} className="post-card__media" aria-hidden="true" tabIndex={-1}>
        {cover ? (
          <img src={cover} alt="" loading="lazy" decoding="async" />
        ) : (
          <span className="post-card__fallback" aria-hidden="true">{category?.name || '随笔'}</span>
        )}
        <span className="post-card__stamp">
          <b>{stamp.day}</b>
          {stamp.month}
        </span>
      </PostLink>
      <div className="post-card__body">
        <p className="eyebrow">
          <span>{category?.name || '未分类'}</span>
          <span className="dot" />
          <span>{readingTime(post)} 分钟阅读</span>
        </p>
        <h3 className="post-card__title">
          <PostLink post={post}>{post?.title}</PostLink>
        </h3>
        <p className="post-card__excerpt">{excerptOf(post, 70)}</p>
      </div>
    </article>
  );
}

export default function PostCard({ post, variant = 'card' }: { post: any; variant?: 'card' | 'row' }) {
  return variant === 'row' ? <PostCardRow post={post} /> : <PostCardTile post={post} />;
}
