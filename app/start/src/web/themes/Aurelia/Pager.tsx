'use client';

/**
 * Aurelia · 琉璃 —— 分页
 *
 * 对应原主题的 aurelia_pagination()：一排圆形页码，当前页实心。
 * 没走共享 Pagination —— 它用的是写死白底的行内样式，和玻璃质感不搭。
 */

import AppLink from '@/components/AppLink';

export default function Pager({
  currentPage = 1,
  totalPages = 1,
  basePath = '/archives',
}: {
  currentPage?: number;
  totalPages?: number;
  basePath?: string;
}) {
  if (!totalPages || totalPages <= 1) return null;

  const pageUrl = (page: number) => (page === 1 ? basePath : `${basePath}/page/${page}`);

  const pages: (number | 'dots')[] = [];
  for (let i = 1; i <= totalPages; i += 1) {
    if (i === 1 || i === totalPages || Math.abs(i - currentPage) <= 1) pages.push(i);
    else if (pages[pages.length - 1] !== 'dots') pages.push('dots');
  }

  return (
    <nav className="pager" aria-label="翻页">
      {currentPage > 1 ? (
        <AppLink href={pageUrl(currentPage - 1)} aria-label="上一页">
          <i className="fa-solid fa-chevron-left" aria-hidden="true" />
        </AppLink>
      ) : null}
      {pages.map((item, index) =>
        item === 'dots' ? (
          <span className="dots" key={`dots-${index}`}>…</span>
        ) : (
          <AppLink
            href={pageUrl(item)}
            key={item}
            className={item === currentPage ? 'current' : ''}
            aria-current={item === currentPage ? 'page' : undefined}
          >
            {item}
          </AppLink>
        ),
      )}
      {currentPage < totalPages ? (
        <AppLink href={pageUrl(currentPage + 1)} aria-label="下一页">
          <i className="fa-solid fa-chevron-right" aria-hidden="true" />
        </AppLink>
      ) : null}
    </nav>
  );
}
