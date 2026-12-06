import type { ReactNode } from 'react';

interface PageTitleProps {
  title: ReactNode;
  icon?: string;
  /**
   * 自定义图标节点。
   *
   * icon 只接受字体类名（渲染成 <i>）；分类 / 标签这类图标可能是内联 SVG、
   * 图片地址，甚至后台自定义的任意标记，需要整块节点时用这个。
   * 两者都传时以 iconNode 为准。
   */
  iconNode?: ReactNode;
  subtitle?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export default function PageTitle({
  title,
  icon,
  iconNode,
  subtitle,
  meta,
  actions,
  className = '',
}: PageTitleProps) {
  const cls = ['blog-page-title', className].filter(Boolean).join(' ');

  return (
    <div className={cls}>
      <div className="blog-page-title-main">
        {/* 竖条放在标题行容器内：它是标题行的左侧强调，窄屏时统计/操作换到第二行，
            竖条仍要贴着标题文字，而不是落到整块标题栏的中线上。
            绝对定位，不参与 main 的 flex 排布；Azure / Renascent 的
            .blog-page-title-main 没有 position，竖条的定位参照不变。 */}
        <span className="blog-page-title-rail" aria-hidden="true" />
        {iconNode ? (
          <span className="blog-page-title-icon" aria-hidden="true">
            {iconNode}
          </span>
        ) : icon ? (
          <span className="blog-page-title-icon" aria-hidden="true">
            <i className={icon} />
          </span>
        ) : null}
        <div className="blog-page-title-copy">
          <h1 className="blog-page-title-text">{title}</h1>
          {subtitle && <div className="blog-page-title-subtitle">{subtitle}</div>}
        </div>
      </div>
      {(meta || actions) && (
        <div className="blog-page-title-side">
          {actions}
          {meta && <div className="blog-page-title-meta">{meta}</div>}
        </div>
      )}
    </div>
  );
}
