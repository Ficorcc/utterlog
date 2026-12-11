'use client';

/**
 * Aurelia · 琉璃 —— 页面头部
 *
 * 对应原主题 aurelia_page_head()：眉标 + 大标题 + 说明 + 右侧工具条。
 */

import type { ReactNode } from 'react';

export default function PageHead({
  eyebrow = '',
  title = '',
  lede = '',
  bar,
}: {
  eyebrow?: string;
  title?: string;
  lede?: string;
  bar?: ReactNode;
}) {
  return (
    <header className="page-head">
      {eyebrow ? <p className="eyebrow"><span>{eyebrow}</span></p> : null}
      {title ? <h1 className="page-head__title">{title}</h1> : null}
      {lede ? <p className="page-head__lede">{lede}</p> : null}
      {bar ? <div className="page-head__bar">{bar}</div> : null}
    </header>
  );
}
