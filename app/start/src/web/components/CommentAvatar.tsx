'use client';

import { useEffect, useMemo, useState, type CSSProperties } from 'react';

/**
 * 评论者头像：按后端给的候选链依次尝试加载，全挂了才退回「昵称首字」占位。
 *
 * 候选链顺序（后端 services/avatar.ts 决定）：
 *   Utterlog 自带 → 站点自己的图床 → Cravatar → Weavatar
 *
 * 组件只负责「谁失败了换下一家」，不知道任何一家是谁 —— 平台地址与顺序
 * 都在后端，避免前后端两处各写一份、改一处漏一处。
 *
 * 组件这边只做两件事：
 *   1. 站点自己的地址排最前面 —— 访客的 IP 不该为了看一张头像先出站一趟；
 *   2. 同一个路径只试一次（本站图床的 64 与 256 两个尺寸是同一张图，
 *      失败一次就都失败）。
 */

const PLACEHOLDER_COLORS = ['#4a9e8e', '#c4956a', '#8b7ec8', '#d4837a', '#6b9dbd'];

function pathOf(url: string) {
  try {
    return new URL(url).pathname;
  } catch {
    return url.split('?')[0];
  }
}

export interface CommentAvatarProps {
  /** 评论者昵称 —— 占位时取首字 */
  name?: string;
  /** 候选链，顺序即优先级 */
  candidates?: string[] | null;
  /** 站点自己的头像地址；候选链里没有同路径的条目时排最前 */
  src?: string | null;
  size?: number;
  className?: string;
  style?: CSSProperties;
  alt?: string;
  /** 圆形（头像）/ 圆角方形 */
  shape?: 'circle' | 'square';
}

export default function CommentAvatar({
  name = '',
  candidates,
  src,
  size = 40,
  className = '',
  style,
  alt = '',
  shape = 'circle',
}: CommentAvatarProps) {
  const chain = useMemo(() => {
    const list = (candidates || []).map((url) => String(url || '').trim()).filter(Boolean);
    const own = String(src || '').trim();
    // src 是站点自己算出来的头像地址。候选链里已经带了同一个地址时
    // 不重复（同一个路径只试一次）；只有 src 的老载荷则把它排最前 ——
    // 站点自己的地址不该排在第三方平台后面。
    const covered = new Set(list.map(pathOf));
    const head = own && !covered.has(pathOf(own)) ? [own] : [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const url of [...head, ...list]) {
      const key = pathOf(url);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(url);
    }
    return out;
  }, [candidates, src]);

  // 用字符串做依赖：父组件每次渲染都会新建数组对象，用数组本身会一直重置
  const chainKey = chain.join('|');
  const [step, setStep] = useState(0);
  useEffect(() => { setStep(0); }, [chainKey]);

  const current = chain[step];
  const label = String(name || '?').trim();
  const radius = shape === 'circle' ? '50%' : Math.max(4, Math.round(size * 0.22));

  if (!current) {
    return (
      <span
        className={className}
        title={label}
        style={{
          width: size, height: size, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          borderRadius: radius, flexShrink: 0, lineHeight: 1,
          background: PLACEHOLDER_COLORS[label.length % 5],
          color: '#fff', fontSize: Math.max(11, Math.round(size * 0.42)), fontWeight: 700,
          ...style,
        }}
      >{(label[0] || '?').toUpperCase()}</span>
    );
  }

  return (
    <img
      src={current}
      alt={alt}
      title={alt || undefined}
      loading="lazy"
      decoding="async"
      /* size 就是渲染方尺寸（style 里也是同一个值），把尺寸写进属性：
         浏览器在图还没解码时就能按这个盒子占位，避免头像逐个落位时的抖动。 */
      width={size}
      height={size}
      onError={() => setStep((s) => s + 1)}
      className={className}
      style={{
        width: size, height: size, objectFit: 'cover', borderRadius: radius,
        flexShrink: 0, background: '#f0f0f0', ...style,
      }}
    />
  );
}
