import { optionValue } from '../db/options';
import { recordFeedFetchFailure, runFeedFetch } from '../routes/compat';
import { refreshFeedIcons } from '../services/feed-icons';
import { runExternalFeedFetch } from './external-feeds';

const initialDelayMs = 60 * 1000;

async function refreshIntervalMs() {
  const configured = Number(await optionValue('feed_fetch_interval_hours', '4'));
  const hours = Number.isFinite(configured) ? Math.min(168, Math.max(1, configured)) : 4;
  return Math.round(hours * 60 * 60 * 1000);
}

export function startFeedFetchCron() {
  const run = async () => {
    try {
      await runFeedFetch({ trackProgress: true });
    } catch (err) {
      console.error('RSS feed fetch cron failed:', err);
      recordFeedFetchFailure(err);
    }
    // 外部 JSON 聚合源（lilog / 允赫聚合）随同一轮 cron 抓取；失败只记录，
    // 不影响 RSS 调度节奏。
    try {
      const external = await runExternalFeedFetch();
      if (external.failed > 0) console.error('[external-feeds] partial failure:', external.errors);
    } catch (err) {
      console.error('[external-feeds] cron failed:', err);
    }
    // 站点图标补齐：订阅源和外部聚合源里出现的站点，第一次见到时抓一次并缓存。
    // 已经抓过的会跳过，所以这里只是增量。
    try {
      const icons = await refreshFeedIcons();
      if (icons.ok > 0) console.log(`[feed-icons] 抓取 ${icons.ok} 个站点图标，失败 ${icons.failed}`);
    } catch (err) {
      console.error('[feed-icons] cron failed:', err);
    } finally {
      setTimeout(run, await refreshIntervalMs()).unref();
    }
  };
  setTimeout(() => { void run(); }, initialDelayMs).unref();
}
