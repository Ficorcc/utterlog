import type { ThemeContextData } from '@/lib/theme-context';

export type DocumentLink = {
  rel: string;
  href: string;
  crossOrigin?: '' | 'anonymous' | 'use-credentials';
  /** rel="preload" requires the resource type for browsers to fetch early. */
  as?: string;
  type?: string;
};

export function startDocumentLinks(ctx: ThemeContextData | null | undefined): DocumentLink[] {
  const links: DocumentLink[] = [
    { rel: 'icon', href: ctx?.site.favicon || '/favicon.ico' },
    // iOS 添加到主屏只认 apple-touch-icon 这个 rel + 固定文件名；manifest 让
    // Android/桌面 PWA 拿到 192/512 图标。两者都由后台上传 favicon 时生成，
    // 没上传过就只是 404 一个图标请求，不影响页面。
    { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
    { rel: 'manifest', href: '/site.webmanifest' },
    // IndieWeb / Amber 通用归属验证：rel="me" 指向本站在 amber.pub 的资料页。
    // 与 head 里的 amber-verification meta 是同一验证的两条通道，两条都留着，
    // 任意一条被认到都能通过。
    // 位置放在 manifest 之后：前三个 link 是 favicon / apple-touch-icon /
    // manifest 的固定顺序（有测试断言），主题样式表又必须排在最后。
    { rel: 'me', href: 'https://amber.pub/u/ficor' },
    // 上游 v3.0.0 把 FontAwesome 换成了 static.bluecdn.com（它自己的 CDN），
    // 并且只预加载 solid 与 light 两个字族。本站继续用自建的 img.ficor.net
    // 镜像，预加载覆盖范围是上游的超集，上游那两项在这里已经覆盖到了。
    { rel: 'preconnect', href: 'https://img.ficor.net', crossOrigin: 'anonymous' },
    // 评论头像走外部平台，首页就有二十来处引用。这两个域名只用来取 DNS，
    // 提前解析能让头像请求少等一个往返；没有连接预建立，隐私面也不扩大。
    { rel: 'dns-prefetch', href: 'https://weavatar.com' },
    { rel: 'dns-prefetch', href: 'https://cravatar.cn' },
    // FontAwesome uses font-display:block, so every family that actually renders
    // on the first screen must be preloaded or its glyphs pop in a later wave.
    // 预加载的是子集字体：整包 7.x 里几千个图标字形里，本站实际用到的只有
    // 两百来个，子集化后单个字族从几百 KB 降到二十几 KB。
    { rel: 'preload', as: 'font', type: 'font/woff2', crossOrigin: 'anonymous',
      href: 'https://img.ficor.net/libs/fontawesome/7.3.1-subset/fa-subset-fa-solid-900.woff2' },
    { rel: 'preload', as: 'font', type: 'font/woff2', crossOrigin: 'anonymous',
      href: 'https://img.ficor.net/libs/fontawesome/7.3.1-subset/fa-subset-fa-regular-400.woff2' },
    { rel: 'preload', as: 'font', type: 'font/woff2', crossOrigin: 'anonymous',
      href: 'https://img.ficor.net/libs/fontawesome/7.3.1-subset/fa-subset-fa-brands-400.woff2' },
    { rel: 'preload', as: 'font', type: 'font/woff2', crossOrigin: 'anonymous',
      href: 'https://img.ficor.net/libs/fontawesome/7.3.1-subset/fa-subset-fa-light-300.woff2' },
    // 字体样式表用的是子集版：只保留本站真正会用到的图标规则，其余字节
    // 与官方整包一致（@font-face / @supports / @media 原样保留）。
    { rel: 'stylesheet', href: 'https://img.ficor.net/libs/fontawesome/7.3.1-subset/fa-subset.css' },
    // 中文正文字体与标题字体，两份都是实打实的 @font-face 源，保留。
    { rel: 'stylesheet', href: 'https://img.ficor.net/fonts/noto-sans-sc.css' },
    { rel: 'stylesheet', href: 'https://img.ficor.net/fonts/alimama-fangyuanti.css' },
    ...(ctx ? [{ rel: 'stylesheet', href: `/themes/${ctx.theme.name}/styles.css?v=${ctx.theme.manifest?.version || '0'}` }] : []),
  ];
  return links;
}
