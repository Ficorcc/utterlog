/**
 * 只允许 http/https 的链接判定。
 *
 * 为什么单独一个文件、还被后台和前台都引：
 *
 * 友链申请的 url / rss_url / logo / avatar 是**匿名用户**能提交、又会被
 * 原样渲染成 `<a href>` 和 `<img src>` 的字段。如果只做「是不是一个合法
 * URL」的格式校验（zod 的 `.url()` 就是这样），那么 `javascript:`、`data:`、
 * `vbscript:` 这些协议会原样落库 —— 后台在待审列表里点一下，就是在后台
 * 自己的 origin 上执行脚本，而后台的 access token 就明文躺在 localStorage
 * 里。
 *
 * 所以分两层：
 *   - 入库前：后端拿它当闸门，不合规的直接 400，不进库；
 *   - 渲染期：后台与前台拿它当兜底，万一库里已经有脏数据（历史遗留、
 *     别的入口写进去的），页面上也不会把它变成可点链接。
 */

/** 允许出现在链接与图片地址里的协议。其它一律拒绝。 */
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

/** URL 里不该出现的空白与控制字符（含换行、制表符 —— 浏览器会忽略它们，但服务端不该忽略）。 */
const CONTROL_CHARS = /[\s\u0000-\u001f\u007f]/;

/**
 * 返回规范化后的 http/https URL；不合规时返回空字符串。
 *
 * 与 backend/http/public-url.ts 的 normalizePublicHttpUrl 的区别：
 * 那个函数是为了「服务端要去访问这个地址」，所以会剥掉 query 与 hash、
 * 并拒绝内网地址。这里是给访客填的链接用的 —— 友链地址常常带参数
 * （?utm_source=…），剥掉就没意义了；这里只卡协议、凭据与控制字符。
 *
 * @param value 待判定的字符串
 */
export function safeHttpUrl(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (CONTROL_CHARS.test(raw)) return '';

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return '';
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) return '';
  // 没有 host 的地址（data:、mailto: 这类）已经上面被协议白名单挡掉了，
  // 这里再兜一层，避免将来白名单放宽时漏出空 host。
  if (!url.hostname) return '';
  // 带用户名密码的地址点开会显示钓鱼提示，也不该收
  if (url.username || url.password) return '';

  return url.toString();
}

/**
 * 判断一个字符串是不是安全的 http/https URL。
 * 不是 URL、协议不在白名单里、带凭据，都返回 false。
 */
export function isSafeHttpUrl(value: unknown): boolean {
  return safeHttpUrl(value) !== '';
}

/**
 * 访客填的网址归一化：没有协议头的补上 `https://`。
 *
 * 评论 / 留言的「网站」一栏，访客往往只写 `imjiayin.com` —— 以前原样存进库，
 * 渲染成 `<a href>` 时浏览器按相对地址解析：后台在 /admin/ 下，链接就变成
 * `https://ficor.net/admin/imjiayin.com`；前台走 /go 的 `new URL()` 也解析
 * 不了（「缺少有效的跳转地址」）。所以在入库前先补上协议头，渲染期再用它兜底。
 *
 * 只收 http/https：`javascript:` / `data:` 这类带协议的照样拒（返回空串），
 * 站内相对路径（以 / 开头）也不是「评论者的网站」，同样不收。
 * `example.com:8080` 这种 host:port 不是协议头，按域名补 https。
 */
export function normalizeHttpUrl(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (CONTROL_CHARS.test(raw)) return '';
  if (/^https?:\/\//i.test(raw)) return safeHttpUrl(raw) ? raw : '';
  if (raw.startsWith('/')) return '';
  if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(raw) && !/^[^/:]+:\d+(\/|$)/.test(raw)) return '';
  const candidate = `https://${raw}`;
  return safeHttpUrl(candidate) ? candidate : '';
}

/**
 * 图片地址判定：在 safeHttpUrl 的基础上，额外允许**站内根路径**。
 *
 * 为什么单独一个：友链头像有三个来源 —— 手填的 logo、 Gravatar、以及服务端
 * 抓回来缓存的本地图标（/uploads/link-icons/xxx.webp）。后者是站内相对
 * 路径，没有协议，但它是同源的、不会构成注入，不能一并拒掉。
 *
 * 站内路径必须以单个 / 开头：双斜杠（//）是协议相对地址、反斜杠会被浏览器
 * 当成分隔符（/\evil.com 实际是 //evil.com），两种都要挡。
 */
export function safeImageUrl(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (raw.startsWith('/') && !raw.startsWith('//') && !raw.includes('\\')) return raw;
  return safeHttpUrl(raw);
}
