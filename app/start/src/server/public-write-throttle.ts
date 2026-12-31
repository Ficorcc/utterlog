/**
 * 公开写接口的频率限制。
 *
 * 为什么放在应用层而不是反向代理：
 *   - Caddy 的 rate_limit 是第三方插件（mholt/caddy-ratelimit），要 xcaddy
 *     编译进去；生产用的是 APT 包版 FrankenPHP，重编会打断它和 php-zts-*
 *     扩展的包依赖。
 *   - 放这里跟着代码走，换服务器、换代理都还在。
 *
 * 为什么需要：这些接口是完全匿名的 —— 没有登录、没有验证码。
 * 友链申请以前连频控都没有，任何人都能往待审列表里灌数据，后台的待审列表被冲垮
 * 是一方面，更麻烦的是每个被提交的 url 都要进一次「同站点是否已提交」查库。
 * 说说评论、匿名评论编辑、点赞、位置反查也是同一类问题：反查一次最多打三份
 * 地图 API（计费），点赞一次就往库里写一行。
 *
 * 计数是单进程内存态：应用是单个 Bun 进程（systemd utterlog-app），够用。
 * 将来要多实例横向扩展，得换成 Redis 或数据库计数。
 */

type Bucket = number[];

const WINDOW_MS = 10 * 60_000;

/**
 * 每个作用域在 10 分钟窗口内允许的次数（按 IP 计）。
 *
 * 友链申请给 5 次：正常人一辈子也就申请一两次，5 次足够覆盖「手滑点重发」。
 * 脚本一小时也就能灌 30 条进来。
 *
 * 说说评论给 10 次：一条说说下面正常人留言也就几条，10 次够用；再多就是脚本
 * 在刷待审列表。
 *
 * 匿名评论编辑给 10 次：编辑窗口本身只有 60 秒，人手根本点不满 10 次。
 *
 * 点赞类给 60 次：长文章下面点赞几十次很正常，但同一 IP 十分钟上百次就不是人。
 *
 * 位置反查给 20 次：一次请求最多打三份地图 API，正常人写一篇带位置的日志
 * 点十几次也就够了。
 */
const LIMITS: Record<string, number> = {
  'links:apply': 5,
  'moments:comment': 10,
  'comments:edit': 10,
  'comments:like': 60,
  'moments:like': 60,
  'location:reverse': 20,
  // 搜索是纯读的，但每次都打一次全表 ilike（无全文索引），成本比写还高：
  // 给 20 次 / 10 分钟，够人翻页翻几十页，脚本灌不动。
  'search:query': 20,
  // 匿名评论一次要跑一遍付费 AI 审核 + 三条通知，是全站最贵的公开写路径：
  // 给 5 次 / 10 分钟，正常人连着写五条也就到顶了。
  'comments:create': 5,
  // CSP 违规上报端点：浏览器可能一次风暴式上报（页面里有几个被拦的源就会
  // 连着报几条），给 120 次 / 10 分钟，够真实上报用，也不会被当放大器。
  'csp:report': 120,
  // 验证码接口：完全匿名，而且本身有算力成本（PoW 难度 4，脚本毫秒级就能解
  // 出来）。以前一点频控都没有，脚本可以无限刷，每次都往内存表里塞一条。
  // 给 30 次 / 10 分钟：正常发一条评论要看一两次验证码（先探模式、再取题），
  // 30 次够十几条评论用完，脚本批量刷则远远不够。
  'captcha:request': 30,
  // RSS 解析（管理员接口，服务端会出网抓取）：60 次 / 10 分钟。
  'rss:parse': 60,
};

const buckets = new Map<string, Bucket>();
let lastSweep = 0;

/** 惰性清理过期条目。不清理的话，Map 会随访问 IP 无限增长。 */
function sweep(now: number) {
  if (now - lastSweep < WINDOW_MS) return;
  lastSweep = now;
  for (const [key, hits] of buckets) {
    const alive = hits.filter((at) => now - at < WINDOW_MS);
    if (alive.length) buckets.set(key, alive);
    else buckets.delete(key);
  }
}

/**
 * 返回 429 表示该拦，返回 null 表示放行。
 *
 * 计数用滑动窗口（记每一次请求的时间戳，丢掉窗口外的），不是固定窗口：
 * 固定窗口下一个人在窗口末尾被拦后，要干等整个窗口结束才能恢复；滑动窗口
 * 让额度随时间一条条回来，也不会出现「连续发 10 条评论就被封十分钟」这种
 * 一次性把正常用户挡在门外的体验。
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
  const hits = (buckets.get(key) || []).filter((at) => now - at < WINDOW_MS);

  if (hits.length >= max) {
    buckets.set(key, hits);
    const oldest = hits[0] || now;
    const retryAfter = Math.max(1, Math.ceil((oldest + WINDOW_MS - now) / 1000));
    const response = Response.json(
      { success: false, error: { code: 'RATE_LIMITED', message: '提交过于频繁，请稍后再试' } },
      { status: 429 },
    );
    response.headers.set('retry-after', String(retryAfter));
    return response;
  }

  hits.push(now);
  buckets.set(key, hits);
  return null;
}

/** 供测试用：清空计数。 */
export function resetPublicWriteThrottle() {
  buckets.clear();
  lastSweep = 0;
}
