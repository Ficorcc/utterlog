'use client';

import { forwardRef, useCallback, useEffect, useRef, useState } from 'react';

function retryUrl(src: string): string {
  try {
    const url = new URL(src, window.location.origin);
    url.searchParams.set('retry', '1');
    return url.toString();
  } catch {
    return src;
  }
}

/**
 * 给图片 URL 追加一个「重试次数」参数 —— 同一张图重试时 URL 必须变，
 * 否则浏览器会直接复用上一次失败的那条缓存，点了重试也没反应。
 */
export function withRetryParam(src: string, attempt: number): string {
  if (!attempt || !src || src.startsWith('data:')) return src;
  const sep = src.includes('?') ? '&' : '?';
  return `${src}${sep}retry_${attempt}=${Date.now()}`;
}

interface ResilientImageProps extends React.ImgHTMLAttributes<HTMLImageElement> {}

const ResilientImage = forwardRef<HTMLImageElement, ResilientImageProps>(function ResilientImage(
  { src, onError, ...props },
  ref,
) {
  const [resolvedSrc, setResolvedSrc] = useState(src);
  const retriedSrcRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    setResolvedSrc(src);
    retriedSrcRef.current = undefined;
  }, [src]);

  const handleError = useCallback((event: React.SyntheticEvent<HTMLImageElement>) => {
    onError?.(event);
    if (typeof src !== 'string' || !src || src.startsWith('data:')) return;
    // 每张图最多自动重试一次。之前只有 img.pancdn.net 会重试，图床抖动
    // （502 / 超时 / 连接重置）时其它图源直接变成永久裂图 —— 重试仍然失败
    // 时由 LazyImage 给出「点击重试」，不再无限转圈。
    if (retriedSrcRef.current === src) return;
    retriedSrcRef.current = src;
    setResolvedSrc(retryUrl(src));
  }, [onError, src]);

  return <img ref={ref} {...props} src={resolvedSrc} onError={handleError} />;
});

export default ResilientImage;
