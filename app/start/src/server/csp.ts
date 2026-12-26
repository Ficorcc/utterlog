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
 * 只有「带地图的页面」需要 `'unsafe-eval'`。
 *
 * 高德 JS API 2.0 的 DomRender（`webapi.amap.com/mapsplugin?...&cls=DomRender`）
 * 用 eval 动态构造渲染器：缺了 `'unsafe-eval'` 会抛
 * `EvalError` → `N.Module.DomRender is not a constructor`，瓦片图层根本不创建，
 * 于是页面只剩 Marker 圆点、底图全灰（2026-12-26 线上实测）。
 * 这个关键字是全站级的，所以只在确实加载地图的 HTML 响应上追加，
 * 其余页面保持严格策略（基础策略里永远没有 `'unsafe-eval'`）。
 */
const MAP_PAGE_PREFIXES = ['/footprints', '/admin'];

export function needsMapEvalCsp(pathname: string): boolean {
  const path = String(pathname || '').split('?')[0];
  return MAP_PAGE_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

export function cspForPathname(basePolicy: string, pathname: string): string {
  if (!needsMapEvalCsp(pathname)) return basePolicy;
  return basePolicy
    .split(';')
    .map((part) => (part.trim().startsWith('script-src ') ? `${part.trim()} 'unsafe-eval'` : part.trim()))
    .join('; ');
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
  // 自建统计（plost）：后台「代码注入」里挂的 script.js，beacon 走同域的
  // /api/send。曾经漏在这里 → 脚本被 CSP 拦下不执行，统计从上线那一刻起
  // 每分钟丢一段 PV，而页面看起来完全正常（只是统计不涨）。
  'https://stats.ficor.net',
  // Mapbox GL JS（前台足迹页、后台访客来源地图）：样式与瓦片请求。
  'https://api.mapbox.com',
  // 高德地图 JS API 2.0（前台足迹页、后台访客来源地图）：loader.js、maps、init 与 o*.amap.com 样式瓦片。
  'https://webapi.amap.com',
  'https://jsapi.amap.com',
  'https://*.amap.com',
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
 *   - api.mapbox.com / events.mapbox.com  Mapbox GL JS 样式、瓦片与遥测
 *   - webapi.amap.com / restapi.amap.com / *.is.autonavi.com
 *                       高德地图 JS API 2.0 脚本与瓦片请求
 *   - api.github.com  GitHub 仓库卡片（`GitHubRepoCard.tsx`）
 *   - id.utterlog.com 通行证校验
 * 其余（本站 /api/v1）由 `'self'` 覆盖。
 */
const CONNECT_HOSTS = [
  'https://api.mapbox.com',
  'https://events.mapbox.com',
  'https://webapi.amap.com',
  'https://jsapi.amap.com',
  'https://*.amap.com',
  'https://restapi.amap.com',
  'https://*.is.autonavi.com',
  'https://api.github.com',
  'https://id.utterlog.com',
  // 统计脚本的 beacon 上报端点（与 script-src 同源，见 SCRIPT_HOSTS 注释）。
  'https://stats.ficor.net',
  // 山影主题日历挂件走的是 XHR（fetch），不归 script-src 管 —— 同一个域名
  // 在 script-src 里放行不等于 connect-src 也放行：漏了它，日历挂件静默
  // 拿不到数据，页面其它部分却完全正常。
  'https://api.jieqi.dev',
];

/** 内嵌播放器：YouTube / B 站 / Twitter 挂件。 */
const FRAME_HOSTS = [
  'https://www.youtube.com',
  'https://player.bilibili.com',
  'https://platform.twitter.com',
  // 通行证脚本会创建一个隐藏的 iframe（id.utterlog.com/passport/check）
  // 做身份检查 —— 拦了它，通行证识别静默失效：访客照样能留言，
  // 但「已验证身份」的徽标与免填字段全都不出现。
  'https://id.utterlog.com',
];

/**
 * 从后台「代码注入」的内容里抽出第三方域名，并入 CSP 白名单。
 *
 * 为什么要做这一步：后台那个输入框允许站长挂任意第三方的 script / link / pixel。
 * CSP 一旦是「写死的域名列表」，站长往里加一个统计脚本，页面看起来正常但那个
 * 脚本静默不执行 —— 这就是统计断档那次事故的根因。把「人肉维护白名单」换成
 * 「从注入内容里自动并入」，第三方脚本就变成开箱即用，而不是每次都要改代码
 * 重新部署。
 *
 * 只取 origin（scheme + host + port），不含路径：`script-src` / `connect-src`
 * 的源表达式本来就是按 origin 匹配的。
 *
 * 逐个 URL 解析而不是裸正则截字符串，避免把 `https://a.com/x` 截成
 * `https://a.com/x` 之外的东西；解析失败（相对路径、协议相对等）就跳过。
 */
export function extractInjectedOrigins(html: string): string[] {
  const source = String(html || '');
  if (!source) return [];
  const found = new Set<string>();
  // 匹配绝对 URL 与协议相对 URL。终止符覆盖了 HTML 属性里的引号、空格、
  // 尖括号，以及 JS 字符串里的引号。
  const pattern = /https?:\/\/[^\s"'<>\\)]+|\/\/[^\s"'<>\\)]+/g;
  for (const match of source.matchAll(pattern)) {
    const raw = match[0];
    try {
      const url = new URL(raw.startsWith('//') ? `https:${raw}` : raw);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
      if (!url.hostname) continue;
      // 同源的不必再加一遍（'self' 已经覆盖），省得策略文本变长。
      found.add(url.origin);
    } catch {
      // 不是合法 URL（相对路径、模板占位符等）→ 忽略。
    }
  }
  return [...found];
}

/**
 * 把额外 origin 并进白名单，去重并排除已经在静态列表里的。
 */
function mergeOrigins(extraOrigins: string[]): string[] {
  const known = new Set([...SCRIPT_HOSTS, ...STYLE_HOSTS, ...CONNECT_HOSTS, ...FONT_HOSTS]);
  const merged: string[] = [];
  for (const raw of extraOrigins || []) {
    const origin = String(raw || '').trim().replace(/\/+$/, '');
    if (!origin || known.has(origin)) continue;
    known.add(origin);
    merged.push(origin);
  }
  return merged;
}

export function buildContentSecurityPolicy(extraOrigins: string[] = []): string {
  const injected = mergeOrigins(extraOrigins);
  const directives: Array<[string, string[]]> = [
    ['default-src', ["'self'"]],
    ['base-uri', ["'self'"]],
    ['object-src', ["'none'"]],
    ['frame-ancestors', ["'none'"]],
    ['form-action', ["'self'"]],
    // 'unsafe-inline' 是刚需：框架内联脚本 + 后台代码注入的内联脚本。
    // 'wasm-unsafe-eval' 只放行 WebAssembly 编译：mapbox-gl 的 blob worker
    // 要编译 WASM 才能跑瓦片解析，缺了它 CSP 会报 blocked=wasm-eval，
    // 足迹页/访客地图的 Mapbox 候选直接失败（比 'unsafe-eval' 严格得多，
    // 后者会连 new Function / eval 一起放开，这里不放开）。
    ['script-src', ["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'", ...SCRIPT_HOSTS, ...injected]],
    // 独立于 script-src 生效：HTML 内联事件属性（onclick=…）一律不跑。
    ['script-src-attr', ["'none'"]],
    ['style-src', ["'self'", "'unsafe-inline'", ...STYLE_HOSTS, ...injected]],
    ['img-src', ["'self'", 'data:', 'blob:', ...IMG_HOSTS, 'https:']],
    ['font-src', ["'self'", 'data:', ...FONT_HOSTS, ...injected]],
    ['connect-src', ["'self'", ...CONNECT_HOSTS, ...injected]],
    // 影视页的 video_url 可能指向任意外部 CDN，所以这里放开 https:。
    ['media-src', ["'self'", 'blob:', 'data:', 'https:']],
    // 保留 blob: 供 mapbox-gl 的 worker 使用。
    ['worker-src', ["'self'", 'blob:']],
    ['frame-src', ["'self'", ...FRAME_HOSTS]],
    ['manifest-src', ["'self'"]],
    // 违规上报端点（前端浏览器自动 POST 过来）。
    ['report-uri', ['/api/v1/csp-report']],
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
