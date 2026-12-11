'use client';

/**
 * Aurelia · 琉璃 —— 分类总览 / 标签总览
 *
 * 用原主题的玻璃卡列表排布：每行一个名称 + 篇数 + 箭头。
 */

import AppLink from '@/components/AppLink';
import PageHead from './PageHead';
import { ListTools } from './ArchivePage';

export default function CategoriesPage({ categories = [] }: { categories?: any[] }) {
  const list = [...(categories || [])].sort((a: any, b: any) => Number(b.count || 0) - Number(a.count || 0));
  return (
    <div className="grid grid--list">
      <PageHead
        eyebrow="分类"
        title="全部分类"
        lede={`共 ${list.length} 个分类`}
        bar={<ListTools />}
      />
      <div className="feed">
        {list.length ? (
          list.map((item: any) => (
            <AppLink href={`/categories/${encodeURIComponent(item.slug)}`} className="post-card post-card--row" key={item.id}>
              <span className="post-card__badge" aria-hidden="true">{(item.name || '·').slice(0, 1)}</span>
              <div className="post-card__body">
                <h3 className="post-card__title">{item.name}</h3>
                <p className="post-card__meta">
                  <span>{Number(item.count || 0)} 篇</span>
                  {item.description ? <><span className="dot" /><span>{item.description}</span></> : null}
                </p>
              </div>
              <i className="fa-solid fa-arrow-right post-card__go" aria-hidden="true" />
            </AppLink>
          ))
        ) : (
          <section className="panel panel--empty">
            <p className="eyebrow"><span>空</span></p>
            <h2 className="panel__empty-title">还没有分类</h2>
            <p className="panel__empty-note">发布文章时顺手加一个分类吧。</p>
          </section>
        )}
      </div>
    </div>
  );
}
