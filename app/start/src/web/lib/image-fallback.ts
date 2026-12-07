/**
 * 图片兜底：换一次备用地址；备用地址也不行就把图隐藏（露出首字母色块）。
 *
 * 之前几个友链视图的 onError 是无条件 `img.src = 兜底地址` —— 当 src 本来
 * 就是兜底地址时（头像和 logo 都为空，只剩 favicon.la 这类外链图标），
 * onError 会自己触发自己：同一个 URL 被无限次重试。实测一次 /links 页面
 * 加载就打出了 1 万多个重复请求，占满浏览器连接池，页面上的其它图片
 * （含随机封面）也跟着加载不出来。
 *
 * 这里统一规则：
 *   1. 只换一次（dataset.fallback 标记），不无限重试；
 *   2. 当前地址已经就是兜底地址 → 直接隐藏，不再发请求；
 *   3. 没有兜底地址 → 直接隐藏。
 */
export function applyImageFallback(img: HTMLImageElement, fallbackUrl: string) {
  const fallback = String(fallbackUrl || '').trim();
  if (!fallback) {
    img.style.display = 'none';
    return;
  }
  const current = img.getAttribute('src') || '';
  const sameTarget = (() => {
    try {
      return new URL(current, window.location.href).href === new URL(fallback, window.location.href).href;
    } catch {
      return current === fallback;
    }
  })();
  if (sameTarget || img.dataset.fallback === '1') {
    img.style.display = 'none';
    return;
  }
  img.dataset.fallback = '1';
  img.src = fallback;
}
