'use client';

import { linkTagColor, linkTagDef, linkTagDefs, LINK_TAG_DEFS, type LinkTagDef } from '@shared/link-tags';

const SVG_BASE = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true as const,
};

/** 单个彩色图标：内联 SVG，不依赖站内裁剪过的 FontAwesome 字形集。 */
export function LinkTagIcon({ tag, className = '' }: { tag: LinkTagDef; className?: string }) {
  const style = {
    color: linkTagColor(tag),
    display: 'inline-flex',
    alignItems: 'center',
    fontSize: 14,
    lineHeight: 1,
  };
  const cls = `sy-link-tag-icon sy-link-tag-${tag.key} ${className}`.trim();
  if (tag.key === 'female') {
    return (
      <svg {...SVG_BASE} className={cls} style={style} width="15" height="15">
        <circle cx="12" cy="9" r="5.5" />
        <path d="M12 14.5V22M9 19h6" />
      </svg>
    );
  }
  if (tag.key === 'tech') {
    return (
      <span className={`${cls} sy-link-tag-code`} style={{ ...style, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 15, fontWeight: 700, letterSpacing: '0.5px' }} aria-hidden="true">
        &lt;&gt;
      </span>
    );
  }
  if (tag.key === 'life') {
    return (
      <svg {...SVG_BASE} className={cls} style={style} width="15" height="15">
        <path d="M4 4h13v8a6 6 0 0 1-6 6h-1a6 6 0 0 1-6-6V4Z" />
        <path d="M17 6h2a3 3 0 0 1 0 6h-2" />
        <path d="M3 22h16" />
      </svg>
    );
  }
  if (tag.key === 'thought') {
    return (
      <svg {...SVG_BASE} className={cls} style={style} width="16" height="16" strokeWidth={1.7}>
        <path d="M12 5a3 3 0 1 0-5.997.125A4 4 0 0 0 3.477 10.9a4 4 0 0 0 .556 6.587A4 4 0 1 0 11.98 22.7" />
        <path d="M12 5a3 3 0 1 1 5.997.125A4 4 0 0 1 20.523 10.9a4 4 0 0 1-.556 6.587A4 4 0 1 1 12.02 22.7" />
        <path d="M12 5v17.7M9 7.5c1.2 0 1.8.7 1.8 1.8s-1.2 1.8-2.4 1.8-1.8.7-1.8 1.8M15 7.5c-1.2 0-1.8.7-1.8 1.8s1.2 1.8 2.4 1.8 1.8.7 1.8 1.8" />
      </svg>
    );
  }
  if (tag.key === 'recommend') {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" className={cls} style={style} width="15" height="15" aria-hidden="true">
        <path d="M2 20h4V9H2v11Zm20-9.5c0-1.1-.9-2-2-2h-5.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.59 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2Z" />
      </svg>
    );
  }
  return <span className={cls} style={style} aria-hidden="true">{tag.symbol}</span>;
}

/** 友链条目名称后面的彩色符号串（与参考图卡片一致，只出图标不出文字）。 */
export function LinkTagIcons({ tags }: { tags: unknown }) {
  const defs = linkTagDefs(tags);
  if (!defs.length) return null;
  return (
    <span className="sy-link-tag-icons" style={{ display: 'inline-flex', alignItems: 'center', flex: 'none', gap: 6 }}>
      {defs.map((tag) => (
        <span className="sy-link-tag" key={tag.key} title={tag.label} aria-label={tag.label}>
          <LinkTagIcon tag={tag} />
        </span>
      ))}
    </span>
  );
}

/** 列表顶部的彩色标签图例；点击可按标签筛选，再点一次取消。 */
export function LinkTagLegend({
  linkTags,
  active,
  onToggle,
}: {
  linkTags: unknown[];
  active: string;
  onToggle: (key: string) => void;
}) {
  const customKeys = Array.from(new Set(
    linkTags.flatMap((raw) => linkTagDefs(raw).filter((def) => !def.cssVar).map((def) => def.key)),
  ));
  const defs = [...LINK_TAG_DEFS, ...customKeys.map((key) => linkTagDef(key)).filter((def): def is LinkTagDef => !!def)];
  return (
    <div className="sy-links-tag-legend" role="group" aria-label="按标签筛选友链">
      {defs.map((tag) => {
        const isActive = active === tag.key;
        return (
          <button
            type="button"
            key={tag.key}
            className={`sy-links-tag-filter${isActive ? ' is-active' : ''}`}
            aria-pressed={isActive}
            title={isActive ? `取消「${tag.label}」筛选` : `只看「${tag.label}」友链`}
            onClick={() => onToggle(tag.key)}
          >
            <LinkTagIcon tag={tag} />
            <span className="sy-links-tag-label" style={{ color: linkTagColor(tag) }}>{tag.label}</span>
          </button>
        );
      })}
    </div>
  );
}
