'use client';

/**
 * Aurelia · 琉璃 —— 首页
 *
 * 对应原主题 index.php 的杂志式四版块：
 *   1. 最新一篇（Hero，大标题 + 摘要 + 继续阅读 + 封面）
 *   2. 分类占比（环形图 + 图例）
 *   3. 最近更新（三条横向小卡）
 *   4. 更新节奏（近 9 个月发布柱状图 + 热门标签）
 *
 * 数据来源全部走服务端已有的 props / 主题上下文，没有额外请求：
 *   分类占比 → ctx.categories 的 count 与 ctx.archiveStats.post_count
 *   更新节奏 → ctx.archiveStats.heatmap（近一年按天的发布数）按月汇总
 */

import { useMemo } from 'react';
import AppLink from '@/components/AppLink';
import PostLink from '@/components/blog/PostLink';
import { randomCoverUrl } from '@/lib/blog-image';
import { useThemeContext } from '@/lib/theme-context';
import { PostCardRow } from './PostCard';
import { aureliaCopy } from '@shared/aurelia-theme';
import { categoryOf, excerptOf, Icon, postDate, readingTime } from './aurelia-shared';

const SHARE_COLORS = ['var(--accent)', 'var(--accent-2)', 'var(--accent-3)'];

type Share = { name: string; count: number; percent: number; color: string };

function useMonthlyActivity(heatmap: { date: string; count: number }[] | undefined, months = 9) {
  return useMemo(() => {
    const buckets = new Map<string, number>();
    const now = new Date();
    const keys: { key: string; label: string }[] = [];
    for (let i = months - 1; i >= 0; i -= 1) {
      const date = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      buckets.set(key, 0);
      keys.push({ key, label: `${date.getMonth() + 1} 月` });
    }
    (heatmap || []).forEach((entry) => {
      const key = String(entry.date || '').slice(0, 7);
      if (buckets.has(key)) buckets.set(key, (buckets.get(key) || 0) + Number(entry.count || 0));
    });
    return keys.map((item) => ({ label: item.label, count: buckets.get(item.key) || 0 }));
  }, [heatmap, months]);
}

export default function HomePage({
  posts = [],
  categories: serverCategories = [],
  archiveStats: serverStats = {},
}: {
  posts?: any[];
  categories?: any[];
  archiveStats?: any;
  [key: string]: unknown;
}) {
  const ctx = useThemeContext();
  const copy = aureliaCopy(ctx.options);
  const categories = serverCategories.length ? serverCategories : (ctx.categories || []);
  const stats = serverStats?.post_count ? serverStats : (ctx.archiveStats || {});
  const totalPosts = Number(stats.post_count || 0);
  const hero = posts[0];
  const feed = posts.slice(1, 4);
  const activity = useMonthlyActivity(stats.heatmap);
  const activityMax = Math.max(1, ...activity.map((item) => item.count));

  const shares = useMemo<Share[]>(() => {
    const sorted = [...(categories || [])]
      .filter((item: any) => Number(item.count || 0) > 0)
      .sort((a: any, b: any) => Number(b.count || 0) - Number(a.count || 0))
      .slice(0, 3);
    const base = Math.max(totalPosts, 1);
    return sorted.map((item: any, index: number) => ({
      name: item.name,
      count: Number(item.count || 0),
      percent: Math.round((Number(item.count || 0) / base) * 1000) / 10,
      color: SHARE_COLORS[index % SHARE_COLORS.length],
    }));
  }, [categories, totalPosts]);

  const gradient = useMemo(() => {
    if (!shares.length) return '';
    const stops: string[] = [];
    let cursor = 0;
    shares.forEach((share) => {
      const next = Math.min(100, cursor + share.percent);
      stops.push(`${share.color} ${cursor.toFixed(2)}% ${next.toFixed(2)}%`);
      cursor = next;
    });
    if (cursor < 99.9) stops.push(`rgba(255,255,255,.12) ${cursor.toFixed(2)}% 100%`);
    return `conic-gradient(${stops.join(', ')})`;
  }, [shares]);

  const hotTags = useMemo(
    () => [...(ctx.tags || [])].sort((a, b) => Number(b.count || 0) - Number(a.count || 0)).slice(0, 6),
    [ctx.tags],
  );

  const postsThisMonth = activity.length ? activity[activity.length - 1].count : 0;
  const heroCategory = hero ? categoryOf(hero) : null;
  const heroCover = hero ? (hero.cover_url || randomCoverUrl(hero.id, ctx.options)) : '';
  const heroDate = hero ? postDate(hero) : null;

  return (
    <div className="grid">
      {/* 1. 最新一篇 */}
      <section className="panel panel--hero">
        {hero ? (
          <>
            <header className="panel__head">
              <p className="eyebrow"><span>{copy.heroLabel}</span></p>
              <div className="chipgroup" aria-hidden="true">
                <span className="chip is-on">阅读</span>
                <span className="chip">收藏</span>
              </div>
            </header>

            <PostLink post={hero} className="hero__title-link">
              <h1 className="hero__title">{hero.title}</h1>
            </PostLink>

            <p className="hero__excerpt">{excerptOf(hero, 90)}</p>

            <div className="hero__meta">
              {heroCategory ? (
                <AppLink href={`/categories/${encodeURIComponent(heroCategory.slug)}`} className="chip chip--accent">
                  {heroCategory.name}
                </AppLink>
              ) : null}
              <span className="chip chip--quiet">
                <Icon name="clock" size={14} />
                {readingTime(hero)} 分钟
              </span>
              <span className="chip chip--quiet">
                <Icon name="comment" size={14} />
                {Number(hero.comment_count || 0)}
              </span>
            </div>

            <footer className="hero__foot">
              <PostLink post={hero} className="pill pill--solid">
                继续阅读
                <Icon name="arrow" size={16} />
              </PostLink>
              {heroDate ? (
                <span className="hero__date">
                  {heroDate.getFullYear()} 年 {heroDate.getMonth() + 1} 月 {heroDate.getDate()} 日
                </span>
              ) : null}
            </footer>

            {heroCover ? (
              <div className="hero__media" aria-hidden="true">
                <img src={heroCover} alt="" loading="eager" fetchPriority="high" />
              </div>
            ) : null}
          </>
        ) : (
          <>
            <header className="panel__head">
              <p className="eyebrow"><span>{copy.heroLabel}</span></p>
            </header>
            <p className="panel__empty">还没有文章，写下第一篇吧。</p>
          </>
        )}
      </section>

      {/* 2. 分类占比 */}
      <section className="panel panel--overview">
        <header className="panel__head">
          <p className="eyebrow"><span>分类占比</span></p>
          <AppLink href="/archives" className="panel__more" aria-label="查看全部文章">
            <Icon name="arrow" size={15} />
          </AppLink>
        </header>

        {shares.length ? (
          <>
            <div className="donut-wrap">
              <div className="donut" style={{ '--grad': gradient } as React.CSSProperties}>
                <div className="donut__hole">
                  <strong className="donut__value">{totalPosts}</strong>
                  <span className="donut__label">篇已发布</span>
                </div>
              </div>
            </div>
            <ul className="legend">
              {shares.map((share) => (
                <li className="legend__item" key={share.name}>
                  <span className="legend__swatch" style={{ background: share.color }} />
                  <span className="legend__name">{share.name}</span>
                  <span className="legend__dots" aria-hidden="true" />
                  <span className="legend__value">{share.count}</span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="panel__empty">还没有分类，发布文章时顺手加一个吧。</p>
        )}
      </section>

      {/* 3. 最近更新 */}
      <section className="panel panel--feed">
        <header className="panel__head">
          <p className="eyebrow"><span>最近更新</span></p>
          <AppLink href="/archives" className="panel__link">
            全部
            <Icon name="chevron" size={14} />
          </AppLink>
        </header>

        <div className="feed">
          {feed.length ? (
            feed.map((post: any) => <PostCardRow post={post} key={post.id} />)
          ) : (
            <p className="panel__empty">再写一篇，这里就热闹了。</p>
          )}
        </div>
      </section>

      {/* 4. 更新节奏 */}
      <section className="panel panel--rhythm">
        <header className="panel__head">
          <p className="eyebrow"><span>更新节奏</span></p>
          <span className="panel__tag">近 9 个月</span>
        </header>

        <div className="rhythm__figure">
          <strong className="rhythm__value">{postsThisMonth}</strong>
          <span className="rhythm__unit">篇 · 本月</span>
        </div>

        <div className="spark" role="img" aria-label="近 9 个月每月发布数量">
          {activity.map((item) => {
            const height = Math.max(6, Math.round((item.count / activityMax) * 100));
            return (
              <span className="spark__bar" style={{ '--h': `${height}%` } as React.CSSProperties} key={item.label}>
                <span className="spark__tip">{item.count}</span>
              </span>
            );
          })}
        </div>

        <ul className="spark__axis" aria-hidden="true">
          {activity.map((item) => (
            <li key={item.label}>{item.label}</li>
          ))}
        </ul>

        {hotTags.length ? (
          <div className="rhythm__tags">
            {hotTags.map((tag) => (
              <AppLink href={`/tags/${encodeURIComponent(tag.slug)}`} className="chip chip--quiet" key={tag.id}>
                #{tag.name}
              </AppLink>
            ))}
          </div>
        ) : null}
      </section>
    </div>
  );
}
