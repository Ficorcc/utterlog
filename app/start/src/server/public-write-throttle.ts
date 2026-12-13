/**
 * 公开写接口的频率限制（目前只有匿名友链申请在用）。
 *
 * 为什么放在应用层而不是反向代理：
 *   - Caddy 的 rate_limit 是第三方插件（mholt/caddy-ratelimit），要 xcaddy
 *     编译进去；生产用的是 APT 包版 FrankenPHP，重编会打断它和 php-zts-*
 *     扩展的包依赖。
 *   - 放这里跟着代码走，换服务器、换代理都还在。
 *
 * 为什么需要：友链申请是完全匿名的接口 —— 没有登录、没有验证码、也没有任何
 * 频控。任何人都能往待审列表里灌数据，后台的待审列表被冲垮是一方面，
 * 更麻烦的是每个被提交的 url 都要进一次「同站点是否已提交」查库。
 *
 * 计数是单进程内存态：应用是单个 Bun 进程（systemd utterlog-app），够用。
 * 将来要多实例横向扩展，得换成 Redis 或数据库计数。
 */

type Bucket = { count: number; resetAt: number };

const WINDOW_MS = 10 * 60_000;

/**
 * 每个作用域每 10 分钟允许的次数。
 *
 * 友链申请给 5 次：正常人一辈子也就申请一两次，5 次足够覆盖「手滑点重发」。
 * 脚本一小时也就能灌 30 条进来。
 */
const LIMITS: Record<string, number> = {
  'links:apply': 5,
  'federation:comment': 20,
  'federation:follow': 20,
};

const buckets = new Map<string, Bucket>();
let lastSweep = 0;

/** 惰性清理过期条目。不清理的话，Map 会随访问 IP 无限增长。 */
function sweep(now: number) {
  if (now - lastSweep < WINDOW_MS) return;
  lastSweep = now;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

/**
 * 返回 429 表示该拦，返回 null 表示放行。
 *
 * @param scope 作用域（见 LIMITS）
 * @param ip    客户端 IP（由 requestIp 解析）
 */
export function checkPublicWriteThrottle(scope: string, ip: string): Response | null {
  const max = LIMITS[scope];
  if (!max) return null;

  const now = Date.now();
  sweep(now);

  // 拿不到真实 IP 时（直连 9260、没有反代头）requestIp 会回 127.0.0.1。
  // 这时候所有这类请求共用一个桶 —— 正好是「绕过反代直连」的那类请求，
  // 该限就得限，不能因为「分不出 IP」就放过。
  const key = `${scope}:${ip || 'unknown'}`;
  const current = buckets.get(key);
  let bucket: Bucket;
  if (!current || current.resetAt <= now) {
    bucket = { count: 1, resetAt: now + WINDOW_MS };
    buckets.set(key, bucket);
  } else {
    current.count += 1;
    bucket = current;
  }

  if (bucket.count <= max) return null;

  const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
  const response = Response.json(
    { success: false, error: { code: 'RATE_LIMITED', message: '提交过于频繁，请稍后再试' } },
    { status: 429 },
  );
  response.headers.set('retry-after', String(retryAfter));
  return response;
}

/** 供测试用：清空计数。 */
export function resetPublicWriteThrottle() {
  buckets.clear();
  lastSweep = 0;
}
