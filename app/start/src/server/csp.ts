/**
 * Content-Security-Policy —— 全站响应头（在应用层加，代理只透传）。
 *
 * 为什么不走 nonce：TanStack Start 在 SSR 阶段生成的三段内联脚本（滚动恢复、
 * 流式注水、边界脚本）没有可注入 nonce 的入口 —— `router.options.ssr.nonce`
 * 只在**客户端**从 `<meta property="csp-nonce">` 读，服务端没有写这个 meta 的地方。
 * 硬塞 nonce 的结果是这三段脚本被拦 → 页面直接白屏。所以走「不用 nonce、
 * 但把来源域名列死」的路子：
 *
 *   - `script-src` 保留 `'unsafe-inline'`：框架内联脚本 + 后台「代码注入」
 *     （`custom_head_code`）的内联脚本都要靠它才能跑。
 *   - `script-src-attr 'none'` 单独堵掉 HTML 内联事件属性（`onclick=…`）：
 *     这条指令独立于 script-src 生效，script-src 有 `'unsafe-inline'` 也拦得住。
 *   - 外链脚本只能来自下面列出的域名 —— 白名单之外的第三方脚本一律加载失败。
 *
 * 覆盖范围：只对 `text/html` 响应加头（见 `backend/index.ts`）。
 * 静态资源（js / css / 图片 / 上传文件）不加 —— 对它们没有意义，只是白费字节。
 *
 * 生效方式：响应头，不是 meta。
 */

export type CspMode = 'enforce' | 'report' | 'off';

export const CSP_MODES = ['enforce', 'report', 'off'] as const;

/** 运维探针：这个响应上到底挂了哪种 CSP。 */
export const CSP_STATUS_HEADER = 'x-utterlog-csp';

export function normalizeCspMode(raw: string | undefined | null): CspMode {
  const value = String(raw ?? '').trim().toLowerCase();
  if (value === 'report' || value === 'off') return value;
  return 'enforce';
}

/**
 * 站点真实用到的第三方脚本源（核对过代码与线上 HTML）：
 *   - litezoom.dev      灯箱库（`routes/__root.tsx` 的 head scripts）
 *   - id.utterlog.com   通行证脚本（`components/LazyScript.tsx`）
 *   - api.jieqi.dev     山影主题日历挂件（`themes/ShanYing/JieqiNotice.tsx`）
 *   - platform.twitter.com  X 帖子挂件（`components/blog/XPostEmbed.tsx`）
 *   - cdn.jsdelivr.net  hls.js（`components/blog/VideoPostBody.tsx`）
 *   - www.googletagmanager.com / unpkg.com
 *                       后台「代码注入」与访问统计插件的常见落点。
 *                       仓库里查不到确切引用（插件 hook 是后台可写的占位内容），
 *                       但这两家是通用做法，先开着，免得后台一注入就报错。
 */
const SCRIPT_HOSTS = [
  'https://litezoom.dev',
  'https://id.utterlog.com',
  'https://api.jieqi.dev',
  'https://platform.twitter.com',
  'https://cdn.jsdelivr.net',
  'https://www.googletagmanager.com',
  'https://unpkg.com',
];

/**
 * 样式来源：
 *   - `'unsafe-inline'`：全站大量用 React 内联 style（`style={{...}}`），
 *     那是 style attribute，没有它整站样式会全丢。
 *   - img.ficor.net：自建图床 + FontAwesome CSS + 中文字体 CSS
 *   - static.bluecdn.com：山影主题的 `@import` 字体 CSS、后台的 FontAwesome CSS
 */
const STYLE_HOSTS = [
  'https://img.ficor.net',
  'https://static.bluecdn.com',
];

/**
 * 图片来源：自建图床 / 随机封面 / 头像 / 国旗 / 站点截图缩略图 / 视频封面。
 * 末尾的 `https:` 是有意放开的 —— 正文里可以贴任意外链图片（用户自己的
 * 截图常挂在别的图床上），逐个列域名等于让这些图全裂开。图片这条指令
 * 本身不执行脚本，放开 `https:` 的代价远小于「正文图片全挂」的代价。
 * `http:` 不给（混合内容浏览器本来也会拦，`upgrade-insecure-requests` 也会升级）。
 */
const IMG_HOSTS = [
  'https://img.ficor.net',
  'https://static.bluecdn.com',
  'https://gravatar.bluecdn.com',
  'https://img.et',
  'https://flagcdn.io',
  'https://s0.wp.com',
  'https://img.youtube.com',
  'https://api.mapbox.com',
];

/** 字体：只有自建图床与 bluecdn 两处。 */
const FONT_HOSTS = [
  'https://img.ficor.net',
  'https://static.bluecdn.com',
];

/**
 * 连接（fetch / XHR / beacon）：
 *   - api.mapbox.com / events.mapbox.com  足迹地图（`FootprintMap.tsx`）
 *   - api.github.com  GitHub 仓库卡片（`GitHubRepoCard.tsx`）
 *   - id.utterlog.com 通行证校验
 * 其余（本站 /api/v1）由 `'self'` 覆盖。
 */
const CONNECT_HOSTS = [
  'https://api.mapbox.com',
  'https://events.mapbox.com',
  'https://api.github.com',
  'https://id.utterlog.com',
];

/** 内嵌播放器：YouTube / B 站 / Twitter 挂件。 */
const FRAME_HOSTS = [
  'https://www.youtube.com',
  'https://player.bilibili.com',
  'https://platform.twitter.com',
];

export function buildContentSecurityPolicy(): string {
  const directives: Array<[string, string[]]> = [
    ['default-src', ["'self'"]],
    ['base-uri', ["'self'"]],
    ['object-src', ["'none'"]],
    ['frame-ancestors', ["'none'"]],
    ['form-action', ["'self'"]],
    // 'unsafe-inline' 是刚需：框架内联脚本 + 后台代码注入的内联脚本。
    ['script-src', ["'self'", "'unsafe-inline'", ...SCRIPT_HOSTS]],
    // 独立于 script-src 生效：HTML 内联事件属性（onclick=…）一律不跑。
    ['script-src-attr', ["'none'"]],
    ['style-src', ["'self'", "'unsafe-inline'", ...STYLE_HOSTS]],
    ['img-src', ["'self'", 'data:', 'blob:', ...IMG_HOSTS, 'https:']],
    ['font-src', ["'self'", 'data:', ...FONT_HOSTS]],
    ['connect-src', ["'self'", ...CONNECT_HOSTS]],
    // 影视页的 video_url 可能指向任意外部 CDN，所以这里放开 https:。
    ['media-src', ["'self'", 'blob:', 'data:', 'https:']],
    // mapbox-gl 用 blob: worker。
    ['worker-src', ["'self'", 'blob:']],
    ['frame-src', ["'self'", ...FRAME_HOSTS]],
    ['manifest-src', ["'self'"]],
    ['upgrade-insecure-requests', []],
  ];

  return directives
    .map(([name, values]) => (values.length ? `${name} ${values.join(' ')}` : name))
    .join('; ');
}

/**
 * 该模式下用哪个头名。`off` 表示完全不加 CSP 头。
 */
export function cspHeaderName(mode: CspMode): 'content-security-policy' | 'content-security-policy-report-only' | null {
  if (mode === 'enforce') return 'content-security-policy';
  if (mode === 'report') return 'content-security-policy-report-only';
  return null;
}

/**
 * 给 HTML 响应挂 CSP 头。
 *
 * 只处理 `text/html`：静态资源与 API（application/json）不加头。
 * 返回新 Response 而不是就地改 headers —— SSR 响应来自 fetch，headers 可能是
 * 不可变的；重新包装只发生在 HTML 上，不会碰到 backend/web/start.ts 里担心的
 * Range 切片场景（那是媒体文件走的路径）。
 */
export function applyContentSecurityPolicy(
  response: Response,
  mode: CspMode,
  policy: string = buildContentSecurityPolicy(),
): Response {
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.toLowerCase().includes('text/html')) return response;

  const headers = new Headers(response.headers);
  headers.set(CSP_STATUS_HEADER, mode);
  const headerName = cspHeaderName(mode);
  if (headerName) headers.set(headerName, policy);

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
