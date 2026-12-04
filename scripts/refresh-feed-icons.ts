/**
 * 手动触发一轮订阅源站点图标抓取。
 *
 * 订阅页的站点图标平时由定时任务增量补齐（app/start/src/backend/services/
 * feed-icons.ts），正常情况下不需要手动跑。新装了站点、批量导入过订阅，
 * 或者想立刻看到图标时，在服务器上执行：
 *
 *   cd /opt/utterlog-v1.6.0
 *   sudo -u utterlog /opt/bun/bin/bun scripts/refresh-feed-icons.ts
 *
 * 已经抓过的站点会跳过，所以反复执行是安全的。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

// 配置与数据库连接都在 .env 里；服务进程的工作目录是发布目录，
// 这里把常见位置都试一遍，找不到就直接用环境变量。
for (const candidate of ['.env', '/opt/utterlog-v1.6.0/.env']) {
  const path = resolve(candidate);
  if (!existsSync(path)) continue;
  for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (key && !process.env[key]) process.env[key] = value;
  }
}

const { refreshFeedIcons } = await import(join(
  dirname(new URL(import.meta.url).pathname),
  '../app/start/src/backend/services/feed-icons',
));

const result = await refreshFeedIcons();
console.log(JSON.stringify({
  total: result.total,
  ok: result.ok,
  failed: result.failed,
  skipped: result.skipped,
  failures: result.results
    .filter((item) => !item.ok)
    .slice(0, 20)
    .map((item) => `${item.host}: ${item.error}`),
}, null, 2));
