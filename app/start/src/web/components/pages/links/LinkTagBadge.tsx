'use client';

import { linkTagColor, linkTagDef, linkTagDefs, LINK_TAG_DEFS, type LinkTagDef } from '@shared/link-tags';

/** 单个彩色图标：预设标签用 FontAwesome（与参考图一致），自定义标签用 ✦。 */
export function LinkTagIcon({ tag, className = '' }: { tag: LinkTagDef; className?: string }) {
  const style = {
    color: linkTagColor(tag),
    display: 'inline-flex',
    alignItems: 'center',
    fontSize: 14,
    lineHeight: 1,
  };
  const common = {
    className: `sy-link-tag-icon ${className}`.trim(),
    style,
    'aria-hidden': true as const,
  };
  if (tag.faIcon) return <i {...common} className={`${common.className} ${tag.faIcon}`} />;
  if (tag.key === 'tech') {
    return (
      <span {...common} className={`${common.className} sy-link-tag-code`} style={{ ...style, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 15, fontWeight: 700, letterSpacing: '0.5px' }}>
        &lt;&gt;
      </span>
    );
  }
  return <span {...common}>{tag.symbol}</span>;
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
