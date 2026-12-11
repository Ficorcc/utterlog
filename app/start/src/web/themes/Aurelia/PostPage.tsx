'use client';

/**
 * Aurelia · 琉璃 —— 文章页
 *
 * 对应原主题 single.php：文章头（分类 / 阅读时长 / 标题 / 作者行 / 封面）、
 * 正文玻璃卡、分类与标签、相邻文章、评论区。
 */

import { useEffect, useState } from 'react';
import AppLink from '@/components/AppLink';
import CommentList from '@/components/blog/CommentList';
import PostContent from '@/components/blog/PostContent';
import PostLink from '@/components/blog/PostLink';
import { useThemeContext } from '@/lib/theme-context';
import { categoryOf, Icon, postDate, readingTime } from './aurelia-shared';

type Adjacent = { prev: any; next: any };

export default function PostPage({ post }: { post: any; options?: Record<string, string> }) {
  const ctx = useThemeContext();
  const [adjacent, setAdjacent] = useState<Adjacent>({ prev: null, next: null });
  const category = categoryOf(post);
  const date = postDate(post);
  const author = post?.author || {};
  const cover = post?.cover_url || '';

  useEffect(() => {
    if (!post?.id) return;
    let alive = true;
    fetch(`/api/v1/posts/${post.id}/navigation`, { cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload) => {
        const data = payload?.data || payload;
        if (alive && data) setAdjacent({ prev: data.prev || null, next: data.next || null });
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [post?.id]);

  return (
    <article className="grid grid--single" data-single>
      <header className="panel panel--article">
        <header className="panel__head">
          <p className="eyebrow">
            {category ? (
              <AppLink href={`/categories/${encodeURIComponent(category.slug)}`}>
                <span>{category.name}</span>
              </AppLink>
            ) : (
              <span>文章</span>
            )}
          </p>
          <div className="chipgroup">
            <span className="chip chip--quiet">
              <Icon name="clock" size={14} />
              {readingTime(post)} 分钟
            </span>
            <span className="chip chip--quiet">
              <Icon name="comment" size={14} />
              {Number(post?.comment_count || 0)}
            </span>
          </div>
        </header>

        <h1 className="article__title">{post?.title}</h1>

        <div className="article__byline">
          <span className="article__avatar">
            {author.avatar ? (
              <img src={author.avatar} alt="" loading="lazy" />
            ) : (
              <i className="fa-regular fa-user" aria-hidden="true" />
            )}
          </span>
          <span className="article__byline-text">
            <span className="article__author">
              {author.nickname || author.username || ctx.owner?.nickname || '博主'}
            </span>
            <span className="article__date">
              <time dateTime={date.toISOString()}>
                {date.getFullYear()} 年 {date.getMonth() + 1} 月 {date.getDate()} 日
              </time>
              {post?.updated_at && post?.updated_at !== post?.published_at ? (
                <>
                  <span className="dot" />
                  <span>更新于 {postDate({ published_at: post.updated_at }).getMonth() + 1} 月 {postDate({ published_at: post.updated_at }).getDate()} 日</span>
                </>
              ) : null}
            </span>
          </span>
        </div>

        {cover ? (
          <figure className="article__cover">
            <img src={cover} alt="" loading="eager" fetchPriority="high" />
          </figure>
        ) : null}
      </header>

      <div className="panel panel--content">
        <div className="prose">
          <PostContent content={post?.content || ''} />
        </div>

        {post?.categories?.length || post?.tags?.length ? (
          <footer className="article__tax">
            {post?.categories?.length ? (
              <div className="article__tax-row">
                <span className="article__tax-label">分类</span>
                {post.categories.map((item: any) => (
                  <AppLink href={`/categories/${encodeURIComponent(item.slug)}`} key={item.id}>{item.name}</AppLink>
                ))}
              </div>
            ) : null}
            {post?.tags?.length ? (
              <div className="article__tax-row">
                <span className="article__tax-label">标签</span>
                {post.tags.map((item: any) => (
                  <AppLink href={`/tags/${encodeURIComponent(item.slug)}`} key={item.id}>{item.name}</AppLink>
                ))}
              </div>
            ) : null}
          </footer>
        ) : null}
      </div>

      {adjacent.prev || adjacent.next ? (
        <nav className="panel panel--adjacent" aria-label="相邻文章">
          {adjacent.prev ? (
            <PostLink post={adjacent.prev} className="adjacent">
              <span className="adjacent__label">
                <Icon name="chevron" size={14} className="adjacent__icon--prev" />
                上一篇
              </span>
              <span className="adjacent__title">{adjacent.prev.title}</span>
            </PostLink>
          ) : null}
          {adjacent.next ? (
            <PostLink post={adjacent.next} className="adjacent adjacent--next">
              <span className="adjacent__label">
                下一篇
                <Icon name="chevron" size={14} />
              </span>
              <span className="adjacent__title">{adjacent.next.title}</span>
            </PostLink>
          ) : null}
        </nav>
      ) : null}

      <section className="panel panel--comments">
        <CommentList postId={post?.id} />
      </section>
    </article>
  );
}
