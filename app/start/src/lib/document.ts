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
    // 上游 v3.0.0 把这一段整块换成了 static.bluecdn.com（它自己的 CDN），
    // 并且只预加载 solid 与 light 两个 FontAwesome 字族。
    // 本站继续用自建的 img.ficor.net 镜像，并且预加载四个字族
    // （solid / regular / brands / light）—— 覆盖范围是上游的超集，
    // 所以上游那两项预加载（solid、light）在这里已经覆盖到了，不会丢。
    { rel: 'preconnect', href: 'https://img.ficor.net', crossOrigin: 'anonymous' },
    // Most article images are served from the site's upload host. Warm its
    // DNS/TCP/TLS connection while the document is parsed so the first image
    // can start transferring immediately when it enters the viewport.
    { rel: 'preconnect', href: 'https://img.ficor.net', crossOrigin: 'anonymous' },
    // FontAwesome uses font-display:block, so every family that actually renders
    // on the first screen must be preloaded or its glyphs pop in a later wave.
    // regular(全站 111 处) 与 brands(22 处，首页社交图标) 的用量不比 solid/light
    // 少，之前只预备了两个族，导致图标分两波出现。
    { rel: 'preload', as: 'font', type: 'font/woff2', crossOrigin: 'anonymous',
      href: 'https://img.ficor.net/libs/fontawesome/7.3.1/webfonts/fa-solid-900.woff2' },
    { rel: 'preload', as: 'font', type: 'font/woff2', crossOrigin: 'anonymous',
      href: 'https://img.ficor.net/libs/fontawesome/7.3.1/webfonts/fa-regular-400.woff2' },
    { rel: 'preload', as: 'font', type: 'font/woff2', crossOrigin: 'anonymous',
      href: 'https://img.ficor.net/libs/fontawesome/7.3.1/webfonts/fa-brands-400.woff2' },
    { rel: 'preload', as: 'font', type: 'font/woff2', crossOrigin: 'anonymous',
      href: 'https://img.ficor.net/libs/fontawesome/7.3.1/webfonts/fa-light-300.woff2' },
    { rel: 'stylesheet', href: 'https://img.ficor.net/libs/fontawesome/7.3.1/css/all.min.css' },
    { rel: 'stylesheet', href: 'https://img.ficor.net/fonts/noto-sans-sc.css' },
    { rel: 'stylesheet', href: 'https://img.ficor.net/fonts/alimama-fangyuanti.css' },
    { rel: 'stylesheet', href: 'https://img.ficor.net/fonts/luo.css' },
    // 下面三份原先写在 globals.css 的 `@import url(...)` 里。CSS @import 必须等
    // 宿主样式表下载并解析完才会发起请求，等于给首屏多串一截关键路径；
    // 提到这里由 <link> 与其它样式表并行发起。
    { rel: 'stylesheet', href: 'https://img.ficor.net/fonts/fugaz-one.css' },
    { rel: 'stylesheet', href: 'https://img.ficor.net/fonts/ubuntu.css' },
    { rel: 'stylesheet', href: 'https://img.ficor.net/fonts/google-sans-code.css' },
    ...(ctx ? [{ rel: 'stylesheet', href: `/themes/${ctx.theme.name}/styles.css?v=${ctx.theme.manifest?.version || '0'}` }] : []),
  ];
  if (ctx?.theme.name !== 'ShanYing') return links;

  // ShanYing uses system UI text, Alimama headings and Noto article text, so
  // the four Latin webfont stylesheets below are dead weight here. But the
  // FontAwesome woff2 preloads must stay: the icon families are all rendered
  // on the first screen (solid / regular / brands / light), and FontAwesome
  // ships font-display:block — without the preload the glyphs stay invisible
  // until the font lands, which is the blank-square window the preload
  // exists to prevent.
  const unusedFonts = new Set(['luo.css', 'fugaz-one.css', 'ubuntu.css', 'google-sans-code.css']);
  return links.filter((link) => !unusedFonts.has(link.href.split('/').pop() || ''));
}
