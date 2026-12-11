'use client';

/**
 * Aurelia · 琉璃 —— 标签总览
 *
 * 按热度排一列玻璃卡：标签名 + 篇数。
 */

import AppLink from '@/components/AppLink';
import PageHead from './PageHead';
import { ListTools } from './ArchivePage';

export default function TagsPage({ tags = [] }: { tags?: any[] }) {
  const list = [...(tags || [])].sort((a: any, b: any) => Number(b.count || 0) - Number(a.count || 0));
  return (
    <div className="grid grid--list">
      <PageHead
        eyebrow="标签"
        title="全部标签"
        lede={`共 ${list.length} 个标签`}
        bar={<ListTools />}
      />
      <div className="feed">
        {list.length ? (
          list.map((item: any) => (
            <AppLink href={`/tags/${encodeURIComponent(item.slug)}`} className="post-card post-card--row" key={item.id}>
              <span className="post-card__badge" aria-hidden="true">#</span>
              <div className="post-card__body">
                <h3 className="post-card__title">{item.name}</h3>
                <p className="post-card__meta">
                  <span>{Number(item.count || 0)} 篇</span>
                </p>
              </div>
              <i className="fa-solid fa-arrow-right post-card__go" aria-hidden="true" />
            </AppLink>
          ))
        ) : (
          <section className="panel panel--empty">
            <p className="eyebrow"><span>空</span></p>
            <h2 className="panel__empty-title">还没有标签</h2>
            <p className="panel__empty-note">给文章加上标签，就会出现在这里。</p>
          </section>
        )}
      </div>
    </div>
  );
}
