import http from 'node:http';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { assertPublicHttpUrl, isPrivateAddress } from './public-url';

/**
 * 统一出网抓取。
 *
 * 为什么需要这个模块：应用里有好几处「拿到一个外部 URL 就去 fetch」的地方
 * （RSS 抓取、OGP 元数据、豆瓣页面、同步媒体下载、后台媒体下载）。它们各自
 * 只在入口处校验了一次「不是内网地址」，而 fetch 默认会自动跟随重定向 ——
 * 一个公网地址 302 到 127.0.0.1 就能绕过去，拿到内网接口的响应。
 *
 * 做法和友链图标抓取一致：`redirect: 'manual'` 逐跳手动跟随，每一跳的地址
 * （相对地址基于上一跳解析）都重新过一遍内网校验，地址本身不合法就直接抛错，
 * 一个请求都不发。
 *
 * 错误分型（PublicFetchError.code）是为了让调用方一眼分清
 * 「地址不被允许」「对方返回了错误状态码」「超时」「响应过大」，
 * 对外消息里不出现解析出来的内网地址。
 */

/** 出网失败的原因分类。 */
export type PublicFetchErrorCode =
  /** 地址不合法：不是 http(s)、指向本机或内网、域名解析到内网。 */
  | 'UNSAFE_URL'
  /** 对方返回了非 2xx 状态码。 */
  | 'HTTP_ERROR'
  /** 超时（AbortSignal 触发）。 */
  | 'TIMEOUT'
  /** 响应体超过上限。 */
  | 'TOO_LARGE'
  /** 跳转次数超过上限。 */
  | 'TOO_MANY_REDIRECTS'
  /** 网络层面的失败（连不上、连接中断等）。 */
  | 'NETWORK_ERROR';

export class PublicFetchError extends Error {
  /** 失败原因分类，调用方据此决定对外说什么。 */
  code: PublicFetchErrorCode;
  /** 对方返回的状态码（仅 HTTP_ERROR 有值）。 */
  status?: number;

  constructor(code: PublicFetchErrorCode, message: string, options?: { status?: number; cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'PublicFetchError';
    this.code = code;
    if (options?.status !== undefined) this.status = options.status;
  }
}

/** 抓取用的 fetch 实现。测试可以注入假的实现来模拟重定向，不碰外网。 */
export type PublicFetchImpl = (url: string, init: RequestInit) => Promise<Response>;

export interface FetchPublicOptions {
  /** 单次请求超时（毫秒）。 */
  timeoutMs?: number;
  /** 最多跟几跳重定向。 */
  maxRedirects?: number;
  /** 额外的请求头。 */
  headers?: Record<string, string>;
  /** 响应体字节数上限，超过就报错（声明值和实际字节数两处都卡）。 */
  maxBytes?: number;
  /** Accept 请求头。 */
  accept?: string;
  /** Referer 请求头。 */
  referer?: string;
  /** User-Agent 请求头。 */
  userAgent?: string;
  /** 注入的 fetch 实现，测试用。 */
  fetchImpl?: PublicFetchImpl;
}

export interface FetchPublicResult {
  /** 最终响应。传了 maxBytes 时是重新组装的副本（body 已经过上限检查）。 */
  response: Response;
  /** 最终地址（跟完重定向之后的那个）。 */
  finalUrl: string;
}

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_MAX_REDIRECTS = 5;

/**
 * 逐跳校验过的外部抓取。
 *
 * 入口地址和每一跳的地址都要过 `assertPublicHttpUrl`：字面量 IP 直接判断，
 * 域名要 DNS 解析后判断。任何一个地址指向本机或内网就抛错，不会发出请求。
 *
 * @param url       入口地址，必须是绝对地址
 * @param options   超时、跳数、大小上限、请求头
 */
export async function fetchPublicUrl(url: string, options: FetchPublicOptions = {}): Promise<FetchPublicResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const doFetch: PublicFetchImpl = options.fetchImpl ?? defaultPublicFetch;

  let current = await resolvePublicTarget(url);
  let response: Response | null = null;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    response = await requestOnce(current, doFetch, timeoutMs, options);
    if (response.status < 300 || response.status >= 400) break;
    const location = response.headers.get('location');
    // 3xx 没有 location 就没法跟，原样交给下面按状态码报错
    if (!location) break;
    if (hop === maxRedirects) throw new PublicFetchError('TOO_MANY_REDIRECTS', '重定向次数过多');
    // 相对地址基于当前这一跳解析，再重新做一次内网校验
    current = await resolveRedirectTarget(location, current.url);
    // 跳转的响应体用不上，放掉，免得占着连接
    await response.body?.cancel().catch(() => {});
  }

  if (!response) throw new PublicFetchError('NETWORK_ERROR', '请求失败');
  if (!response.ok) {
    throw new PublicFetchError('HTTP_ERROR', `HTTP ${response.status}`, { status: response.status });
  }

  const finalUrl = current.url;
  if (!options.maxBytes || !response.body) return { response, finalUrl };

  // content-length 可以撒谎或者干脆没有，声明值先卡一道，实际字节数读完再卡一道
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > options.maxBytes) throw new PublicFetchError('TOO_LARGE', '响应内容过大');
  const bytes = await readLimited(response, options.maxBytes);
  return { response: rebuildResponse(response, bytes), finalUrl };
}

/**
 * 校验一个地址是否可以出网。
 *
 * 校验用 `assertPublicHttpUrl`（含 DNS 解析后的内网判断），但真正发出去的
 * 地址保留原有的 query —— 入口地址的形状由调用方决定，这里不擅自改写。
 */
type ResolvedTarget = { url: string; addresses: { address: string; family: number }[] };

async function resolvePublicTarget(raw: string): Promise<ResolvedTarget> {
  let absolute: URL;
  try {
    absolute = new URL(raw);
  } catch {
    throw new PublicFetchError('UNSAFE_URL', '目标地址格式不合法');
  }
  if (absolute.protocol !== 'http:' && absolute.protocol !== 'https:') {
    throw new PublicFetchError('UNSAFE_URL', '只允许 http/https 地址');
  }
  await assertPublicTarget(absolute.toString());
  // 校验用的解析结果固定下来，真正连接时只连这些 IP（lookup 回调），
  // 防止校验后 DNS 改成内网地址的 rebinding 绕过。
  const host = absolute.hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '');
  const literal = isIP(host);
  let addresses: { address: string; family: number }[];
  if (literal) {
    addresses = [{ address: host, family: literal }];
  } else {
    const records = await lookup(host, { all: true, verbatim: true }).catch(() => []);
    if (records.length === 0) throw new PublicFetchError('UNSAFE_URL', '域名无法解析');
    addresses = records.map((record) => ({ address: record.address, family: record.family }));
  }
  if (addresses.some((record) => isPrivateAddress(record.address))) {
    throw new PublicFetchError('UNSAFE_URL', '不允许访问本机或内网地址');
  }
  return { url: absolute.toString(), addresses };
}

/**
 * 解析跳转地址：相对地址基于当前这一跳解析，然后重新做一次内网校验。
 *
 * 跳转目标的 query 要留着 —— 不少站点用 302 带着参数跳到真正的地址，
 * 把参数丢了就跳歪了。
 */
async function resolveRedirectTarget(location: string, current: string): Promise<ResolvedTarget> {
  let absolute: string;
  try {
    absolute = new URL(location, current).toString();
  } catch {
    throw new PublicFetchError('UNSAFE_URL', '跳转地址格式不合法');
  }
  return resolvePublicTarget(absolute);
}

/**
 * 内网校验。
 *
 * `assertPublicHttpUrl` 抛出的消息里只有结论（不允许访问本机或内网地址之类），
 * 不含地址本身，可以直接对外说；真正的地址留在 cause 里给日志看。
 */
async function assertPublicTarget(target: string) {
  try {
    await assertPublicHttpUrl(target);
  } catch (err) {
    throw new PublicFetchError('UNSAFE_URL', err instanceof Error && err.message ? err.message : '目标地址不被允许', { cause: err });
  }
}

/** 发一次请求，把超时和网络错误翻译成 PublicFetchError。 */
/**
 * 固定 IP 的默认抓取实现：用 node:http/https 的 `lookup` 回调强制连到
 * 校验过的地址，SNI/Host 仍用原域名；不自动解压（不发 Accept-Encoding），
 * 响应以流式返回，交给上面的 maxBytes 限流逻辑。测试注入 fetchImpl 时不走这里。
 */
function pinnedRequest(target: ResolvedTarget, init: RequestInit): Promise<Response> {
  return new Promise((resolve, reject) => {
    let url: URL;
    try { url = new URL(target.url); } catch (err) { reject(err); return; }
    const lib: any = url.protocol === 'https:' ? https : http;
    const host = url.hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '');
    const lookupPinned = (...args: any[]) => {
      const callback = args[args.length - 1];
      const options = typeof args[1] === 'object' && args[1] !== null ? args[1] : {};
      const first = target.addresses[0];
      if (!first) { callback(new Error('no validated address')); return; }
      if (options.all) callback(null, target.addresses.map((r) => ({ address: r.address, family: r.family })));
      else callback(null, first.address, first.family);
    };
    const reqOptions: Record<string, unknown> = {
      protocol: url.protocol,
      hostname: host,
      port: url.port || undefined,
      path: `${url.pathname || '/'}${url.search || ''}`,
      method: init.method || 'GET',
      headers: init.headers,
      lookup: lookupPinned,
    };
    if (url.protocol === 'https:' && !isIP(host)) reqOptions.servername = host;
    const req = lib.request(reqOptions, (res: any) => {
      const headers = new Headers();
      const raw = Array.isArray(res.rawHeaders) ? res.rawHeaders : [];
      for (let i = 0; i + 1 < raw.length; i += 2) {
        try { headers.append(raw[i], raw[i + 1]); } catch {}
      }
      const status = Number(res.statusCode) || 502;
      const hasBody = !(status === 204 || status === 205 || status === 304);
      let body: ReadableStream<Uint8Array> | null = null;
      if (hasBody) {
        body = new ReadableStream<Uint8Array>({
          start(controller) {
            res.on('data', (chunk: Buffer | Uint8Array) => controller.enqueue(new Uint8Array(chunk)));
            res.on('end', () => { try { controller.close(); } catch {} });
            res.on('error', (err: unknown) => { try { controller.error(err); } catch {} });
          },
          cancel() { try { res.destroy(); } catch {} },
        });
      }
      resolve(new Response(body, { status, statusText: res.statusMessage || '', headers }));
    });
    req.on('error', reject);
    const signal = init.signal;
    if (signal) {
      if (signal.aborted) { req.destroy(signal.reason || new Error('aborted')); }
      else signal.addEventListener('abort', () => { try { req.destroy(signal.reason || new Error('aborted')); } catch {} }, { once: true });
    }
    req.end();
  });
}

async function requestOnce(
  target: ResolvedTarget,
  doFetch: PublicFetchImpl,
  timeoutMs: number,
  options: FetchPublicOptions,
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (options.accept) headers.accept = options.accept;
  if (options.referer) headers.referer = options.referer;
  if (options.userAgent) headers['user-agent'] = options.userAgent;
  Object.assign(headers, options.headers || {});
  try {
    const init: RequestInit = {
      method: 'GET',
      redirect: 'manual',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    };
    if (doFetch === defaultPublicFetch) return await pinnedRequest(target, init);
    return await doFetch(target.url, init);
  } catch (err) {
    if (isTimeoutError(err)) throw new PublicFetchError('TIMEOUT', '请求超时', { cause: err });
    throw new PublicFetchError('NETWORK_ERROR', '请求失败', { cause: err });
  }
}

function defaultPublicFetch(url: string, init: RequestInit): Promise<Response> {
  return fetch(url, init);
}

/**
 * 边读边卡上限：超过上限立刻停，不再把整个响应读进内存。
 */
async function readLimited(response: Response, limit: number): Promise<Uint8Array> {
  const body = response.body;
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw new PublicFetchError('TOO_LARGE', '响应内容过大');
      }
      chunks.push(value);
    }
  } catch (err) {
    if (err instanceof PublicFetchError) throw err;
    if (isTimeoutError(err)) throw new PublicFetchError('TIMEOUT', '请求超时', { cause: err });
    throw new PublicFetchError('NETWORK_ERROR', '读取响应失败', { cause: err });
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * 用读完的字节重新组装响应。
 *
 * 原来的 content-length / content-encoding 要去掉：解压后的实际长度和声明值
 * 未必一致，留着会让下游按错误的长度判断。
 */
function rebuildResponse(response: Response, bytes: Uint8Array) {
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.delete('content-encoding');
  // bytes 是自己分配出来的，buffer 就是它本身，长度一致
  return new Response(bytes.buffer as ArrayBuffer, { status: response.status, statusText: response.statusText, headers });
}

function isTimeoutError(err: unknown) {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
}
