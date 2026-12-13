import { assertSecureConfig, config } from './config';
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
import { applyContentSecurityPolicy, buildContentSecurityPolicy } from '../server/csp';

if (Bun.which('git')) {
  const revision = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { stderr: 'ignore' });
  if (revision.success) process.env.BUILD_COMMIT = revision.stdout.toString().trim();
}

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

const cspPolicy = buildContentSecurityPolicy();

const server = Bun.serve({
  port: config.port,
  ...(config.host ? { hostname: config.host } : {}),
  fetch: async (request) => {
    // /uploads 直接由 Bun 下发，不进 SSR 管线：
    // 媒体文件走管线时响应 body 会被重新包装，Range 切片的结束位置与
    // content-length 会丢（浏览器拿不到总长 → 音频 duration=Infinity、
    // 进度条拖不动），流也收不干净。找不到文件时回落到路由处理。
    const pathname = new URL(request.url).pathname;
    if (pathname.startsWith('/uploads/')) {
      const direct = await uploadsResponse(request, pathname);
      if (direct) return direct;
    }
    // 编号重排前留下的旧链接：301 到现在的文章（只跳当前没人用的旧编号）。
    const legacy = await legacyArchiveRedirect(pathname, new URL(request.url).search);
    if (legacy) return legacy;
    const response = await handleStartRequest(request)
      || new Response('TanStack Start service unavailable', { status: 503 });
    // CSP 挂在最外层：SSR 的响应在 web/start.ts 里被重新包装过一次，
    // 只有这里看得到最终要发给客户端的 content-type（只有 text/html 才加头，
    // 静态资源与 API 不加）。策略文本在进程启动时算一次，别每个请求重拼。
    return applyContentSecurityPolicy(response, config.cspMode, cspPolicy);
  },
});

void warmStartFrontend(server.url.origin)
  .then((warmed) => { if (warmed) console.log('TanStack Start frontend warmed'); })
  .catch((err) => { console.error('TanStack Start warmup failed:', err); });
