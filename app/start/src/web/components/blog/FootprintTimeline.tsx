'use client';

import Link from '@/components/AppLink';
import { coverProps } from '@/lib/blog-image';
import { useCallback, useRef } from 'react';

export type FootprintTimelineItem = {
  id: number;
  href: string;
  title: string;
  cover: string;
  location: string;
  flag?: string;
  date: string;
  placeKey: string;
  countryKey?: string;
  cityKey?: string;
  order: number;
};

export default function FootprintTimeline({
  items,
  activeItemId = null,
  onActiveItemChange,
}: {
  items: FootprintTimelineItem[];
  activeItemId?: number | null;
  onActiveItemChange?: (id: number | null) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  const setActive = useCallback((id: number | null) => {
    onActiveItemChange?.(id);
  }, [onActiveItemChange]);

  if (items.length === 0) {
    return <div className="footprint-empty">暂无足迹文章</div>;
  }

  return (
    <div ref={containerRef} className="footprint-timeline-wrap">
      <div className="footprint-timeline">
        {items.map((item) => {
          const active = item.id === activeItemId;
          return (
            <article
              key={item.id}
              data-footprint-id={item.id}
              className={`footprint-card${active ? ' is-active' : ''}`}
              onMouseEnter={() => setActive(item.id)}
              onMouseLeave={() => setActive(null)}
              onFocus={() => setActive(item.id)}
              onBlur={() => setActive(null)}
            >
              <Link href={item.href} prefetch={false} className="footprint-card-cover" onClick={(event) => event.stopPropagation()}>
                {/* 走 coverProps 而不是裸 <img>：它带上 data-blog-image 与
                    data-loaded="0"，这两个属性是接入全站淡入体系的钥匙 ——
                    ImageEffects.tsx 靠事件委托把 data-loaded 翻成 "1"、进视口
                    再翻 data-img-visible，globals 里 html[data-img-effect="fade"]
                    的规则据此把 blur(20px) 解掉。原来这里是裸 img，属性不全，
                    规则一条都匹配不上，图片是「啪」地出现而不是淡入。
                    priority=false → loading="lazy"，懒加载仍然保留。 */}
                <img {...coverProps({ src: item.cover, priority: false })} />
                {active && (
                  <span className="footprint-card-pulse" aria-hidden="true">
                    <svg viewBox="0 0 45 45" xmlns="http://www.w3.org/2000/svg">
                      <g fill="none" fillRule="evenodd" transform="translate(1 1)" strokeWidth="2">
                        <circle cx="22" cy="22" r="6" strokeOpacity="0">
                          <animate attributeName="r" begin="0s" dur="3s" values="6;22" calcMode="linear" repeatCount="indefinite" />
                          <animate attributeName="stroke-opacity" begin="0s" dur="3s" values="1;0" calcMode="linear" repeatCount="indefinite" />
                          <animate attributeName="stroke-width" begin="0s" dur="3s" values="2;0" calcMode="linear" repeatCount="indefinite" />
                        </circle>
                        <circle cx="22" cy="22" r="6" strokeOpacity="0">
                          <animate attributeName="r" begin="1.5s" dur="3s" values="6;22" calcMode="linear" repeatCount="indefinite" />
                          <animate attributeName="stroke-opacity" begin="1.5s" dur="3s" values="1;0" calcMode="linear" repeatCount="indefinite" />
                          <animate attributeName="stroke-width" begin="1.5s" dur="3s" values="2;0" calcMode="linear" repeatCount="indefinite" />
                        </circle>
                        <circle cx="22" cy="22" r="8">
                          <animate attributeName="r" begin="0s" dur="1.5s" values="6;1;2;3;4;5;6" calcMode="linear" repeatCount="indefinite" />
                        </circle>
                      </g>
                    </svg>
                  </span>
                )}
                <span className="footprint-card-order">{item.order}</span>
              </Link>
              <div className="footprint-card-body">
                <Link href={item.href} prefetch={false} className="footprint-card-title" onClick={(event) => event.stopPropagation()}>
                  <strong>{item.title}</strong>
                </Link>
                <div className="footprint-card-meta">
                  <span className="footprint-card-location">
                    <i className="fa-regular fa-location-dot" aria-hidden="true" />
                    {item.flag && <img src={item.flag} alt="" loading="lazy" />}
                    <span>{item.location || '未命名地点'}</span>
                  </span>
                  {item.date && <time dateTime={item.date}>{item.date}</time>}
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
