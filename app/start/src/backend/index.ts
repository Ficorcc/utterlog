import { assertSecureConfig, config } from './config';
import { randomUUID } from 'node:crypto';
import { migrateLegacyBlogThemeOptions } from './blog-theme-options';
import { startAnalyticsRollup } from './analytics/rollup';
import { initDb } from './db/client';
import { startFeedFetchCron } from './social/feed-cron';
import { startCpuMonitor } from './system/metrics';
import { startTelegramDailyReport } from './telegram';
import { startWechatDailyReport } from './wechat';
import { startBackupScheduler } from './routes/backup';
import { startAiQueueRecovery } from './ai/comments';
import { handleStartRequest, preloadStartServer, warmStartFrontend } from './web/start';
import { legacyArchiveRedirect } from './http/legacy-redirect';
import { uploadsResponse } from './static/uploads';
import { applyContentSecurityPolicy, buildContentSecurityPolicy, cspForPathname, extractInjectedOrigins } from '../server/csp';
import { optionValue } from './db/options';
import { currentBuildCommit } from './release-commit';

// 运行中的代码对应哪个提交：读发布流程写下的文件，读不到再退回 git。
// 生产上的 .git 归 root:root，服务用户读不了 git（详见 release-commit.ts）。
const buildCommit = currentBuildCommit();
if (buildCommit) process.env.BUILD_COMMIT = buildCommit;

startCpuMonitor();

const ready = await initDb();
assertSecureConfig(ready);
if (ready) {
  await migrateLegacyBlogThemeOptions().catch((err) => {
    console.error('blog theme migration failed:', err);
  });
  startAnalyticsRollup();
  startTelegramDailyReport();
  startWechatDailyReport();
  startFeedFetchCron();
  startBackupScheduler();
  startAiQueueRecovery();
}
await preloadStartServer().catch((err) => {
  console.error('TanStack Start preload failed:', err);
});

console.log(`Utterlog Bun server listening on :${config.port} (${ready ? 'full' : 'setup-only'} mode)`);

const cspState = { policy: buildContentSecurityPolicy() };

/**
 * CSP 策略跟着后台「代码注入」的内容走：注入里出现的第三方域名自动并入白名单。
 *
 * 以前白名单是写死在代码里的常量 —— 站长往后台加一个统计脚本，脚本被 CSP
 * 静默拦下，页面看着正常但统计再也不涨（上线当天就踩过一次）。
 * 现在改成动态：读一次 custom_head_code，把里面的 origin 并进策略，
 * 之后每分钟重读一次（后台改注入不必重启服务）。
 *
 * 数据库还没起来（setup-only 模式）时读不到值 → 保留静态策略，不影响启动。
 */
async function refreshCspPolicy() {
  try {
    const head = await optionValue('custom_head_code', '');
    const origins = extractInjectedOrigins(head);
    const next = buildContentSecurityPolicy(origins);
    if (next !== cspState.policy) {
      cspState.policy = next;
      console.log(`CSP policy refreshed (${origins.length} injected origin(s))`);
    }
  } catch (err) {
    // 数据库不可用（首次安装 / setup-only）时忽略，静态策略继续用。
  }
}

await refreshCspPolicy();
const cspRefreshTimer = setInterval(() => { void refreshCspPolicy(); }, 60_000);
cspRefreshTimer.unref?.();

const server = Bun.serve({
  port: config.port,
  ...(config.host ? { hostname: config.host } : {}),
  fetch: async (request) => {
    // 每个请求一个 id：出错时能对着日志与访问记录对上同一次请求。
    //
    // 以前只有 JSON API 的 meta 里带 request_id，HTML 页面完全没有 ——
    // 而页面渲染的问题（SSR 报错、某个组件抛异常）恰恰是最需要 trace 的，
    // 那时手里只有一个时间戳和一堆并发日志。
    //
    // id 从请求头继承（上游反代或 CDN 传下来的就沿用），没有就自己生成。
    const requestId = request.headers.get('x-request-id')?.slice(0, 64) || randomUUID();
    // /uploads 直接由 Bun 下发，不进 SSR 管线：
    // 媒体文件走管线时响应 body 会被重新包装，Range 切片的结束位置与
    // content-length 会丢（浏览器拿不到总长 → 音频 duration=Infinity、
    // 进度条拖不动），流也收不干净。找不到文件时回落到路由处理。
    const pathname = new URL(request.url).pathname;
    if (pathname.startsWith('/uploads/')) {
      const direct = await uploadsResponse(request, pathname);
      if (direct) return withRequestId(direct, requestId);
    }
    // 编号重排前留下的旧链接：301 到现在的文章（只跳当前没人用的旧编号）。
    const legacy = await legacyArchiveRedirect(pathname, new URL(request.url).search);
    if (legacy) return withRequestId(legacy, requestId);
    const response = await handleStartRequest(request)
      || new Response('TanStack Start service unavailable', { status: 503 });
    // CSP 挂在最外层：SSR 的响应在 web/start.ts 里被重新包装过一次，
    // 只有这里看得到最终要发给客户端的 content-type（只有 text/html 才加头，
    // 静态资源与 API 不加）。策略文本已经算好（每分钟刷新一次），不每个请求重拼。
    return withRequestId(applyContentSecurityPolicy(response, config.cspMode, cspForPathname(cspState.policy, pathname)), requestId);
  },
});

/**
 * 给响应挂上 request id 头。
 *
 * 响应头可能被反代改写，但 x-request-id 会被原样透传 —— 浏览器开发者工具里
 * 复制一个 id，就能拿去日志里搜出那一次请求的全部上下文。
 */
function withRequestId(response: Response, requestId: string): Response {
  const headers = new Headers(response.headers);
  headers.set('x-request-id', requestId);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

void warmStartFrontend(server.url.origin)
  .then((warmed) => { if (warmed) console.log('TanStack Start frontend warmed'); })
  .catch((err) => { console.error('TanStack Start warmup failed:', err); });
