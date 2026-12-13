'use client';

import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

/**
 * 关于页「自定义介绍」的正文渲染器。
 *
 * 单独成一个模块，是为了让 react-markdown 整条解析管线（约 154 KB）只在
 * 「关于页用 markdown 模式、且 page_about_markdown 非空」时才被下载 ——
 * 之前 AboutContent 静态 import 它，于是每一个页面（包括归档页这种根本
 * 没有关于页的）都白背了这条管线的全部重量。
 */
export default function AboutMarkdown({ content }: { content: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ node: _node, ...props }) => (
          <a
            {...props}
            target={props.href?.startsWith('http') ? '_blank' : undefined}
            rel={props.href?.startsWith('http') ? 'noopener noreferrer' : undefined}
          />
        ),
        /* markdown 里的图片尺寸是作者写死在正文里的，构建期读不到，
           所以不编造 width/height；但统一挂上 lazy/async，
           别让正文图抢首屏带宽。 */
        img: ({ node: _node, ...props }) => (
          <img {...props} loading="lazy" decoding="async" />
        ),
      }}
    >
      {content}
    </ReactMarkdown>
  );
}
