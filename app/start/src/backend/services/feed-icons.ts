import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeSiteHost } from '@shared/link-match';
import { config, table } from '../config';
import { many } from '../db/helpers';
import { fetchSiteIcon } from './link-icons';

/**
 * 订阅页的站点图标抓取。
 *
 * 订阅页的条目来自两类源：
 *   1. RSS 订阅（ul_rss_subscriptions）—— 有 site_url；
 *   2. 外部 JSON 聚合源（ul_feed_external_items）—— 只有文章 link，
 *      站点地址要靠 link 的 host 反推。
 *
 * 之前第二条路在 SQL 里被写成 `'' as site_url`，前端拿不到站点地址，
 * 只能画首字母色块；而第一条路虽然有 site_url，用的却是境外 favicon.la
 * 服务实时取图，国内访问不稳。这里统一改成**服务端自己抓**：
 *
 *   - 抓取逻辑复用友链那套 fetchSiteIcon（跟 HTML 里的 <link rel=icon>、
 *     apple-touch-icon、/favicon.ico 三条路径，ICO 会先解成 PNG）；
 *   - 抓回来的图统一转 64px WebP，存到 `${UPLOAD_DIR}/feed-icons/`；
 *   - 前台用 `/uploads/feed-icons/<file>.webp` 引用，和友链图标同一套静态
 *     文件通道（UPLOAD_DIR 指向 release 目录之外，不会被部署的
 *     rsync --delete 清掉）。
 *
 * 抓不到就留空，前台回落到首字母色块 / 外部 favicon 服务。
 */

const FEED_ICON_DIR = 'feed-icons';
/** 同时抓几个站点。订阅源是百级量级，8 路够快也不至于把出口打满。 */
const CONCURRENCY = 8;

export type FeedIconTarget = {
  host: string;
  siteUrl: string;
  source: 'rss' | 'external';
};

export type FeedIconFetchResult = {
  host: string;
  siteUrl: string;
  ok: boolean;
  iconUrl?: string;
  error?: string;
};

/**
 * 文件名只由 host 决定，同一站点永远复用同一个文件。
 * 带一小段哈希是为了躲开非法域名字符（域名里理论上不该有下划线，
 * 但真出现过）造成的文件名撞车 —— 光靠替换没法反查回 host。
 */
function iconFileName(host: string): string {
  const clean = normalizeSiteHost(host).replace(/[^a-z0-9.-]/g, '_');
  if (!clean) return '';
  const digest = createHash('sha1').update(clean).digest('hex').slice(0, 8);
  return `${clean}-${digest}.webp`;
}

/** host → 本站静态地址（文件不一定存在，调用方要自己判断） */
export function feedIconUrl(host: string): string {
  const file = iconFileName(host);
  return file ? `/uploads/${FEED_ICON_DIR}/${file}` : '';
}

/** 缓存里已经有这个站点的图标吗 */
export function hasFeedIcon(host: string): boolean {
  const file = iconFileName(host);
  if (!file) return false;
  try {
    return existsSync(join(config.uploadDir, FEED_ICON_DIR, file));
  } catch {
    return false;
  }
}

/**
 * 同一站点的常见两种写法：带 www 与不带。
 *
 * 库里同一个人的博客常常两种写法都出现（聚合源给的链接和 RSS 里填的
 * site_url 可能一个带 www 一个不带），而两者的可达性还可能不同 ——
 * 实测 www.weiwenchao.com 可达、weiwenchao.com 从本机连不上。所以抓取时
 * 哪个变体能用就用哪个，查找时两种写法互相认。
 */
export function hostVariants(host: string): string[] {
  const clean = normalizeSiteHost(host);
  if (!clean) return [];
  return clean.startsWith('www.') ? [clean, clean.slice(4)] : [clean, `www.${clean}`];
}

/** 在本站缓存里找这个站点的图标（带 www 与不带都试），找到返回静态地址 */
export function findFeedIcon(host: string): string {
  for (const candidate of hostVariants(host)) {
    if (hasFeedIcon(candidate)) return feedIconUrl(candidate);
  }
  return '';
}

/**
 * 已经抓到的图标清单：host → 本站地址。
 * 目录里存的文件名带了哈希，这里没法从文件名反推 host，改成读一份
 * index.json（host → file）来做映射。
 */
export function cachedFeedIcons(): Map<string, string> {
  const map = new Map<string, string>();
  const dir = join(config.uploadDir, FEED_ICON_DIR);
  try {
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.webp')) continue;
      // 文件名形如 <host>-<hash>.webp，host 本身不含 '-' 结尾的哈希段，
      // 直接去掉最后一段 8 位哈希 + 破折号即可还原。
      const match = /^(.*)-[0-9a-f]{8}\.webp$/.exec(file);
      if (!match) continue;
      map.set(match[1], `/uploads/${FEED_ICON_DIR}/${file}`);
    }
  } catch {
    // 目录还不存在，说明一个都没抓到，返回空表
  }
  return map;
}

/**
 * 文章链接 → 站点根地址。外部聚合源只有 link，靠它反推站点。
 *
 * 域名统一走 normalizeSiteHost 归一：**去掉结尾的点**。库里确实躺着
 * `https://www.weiwenchao.com./3012.html` 这种带尾点的地址 —— 尾点域名在
 * DNS 上等价，但 TLS 证书签的是不带尾点的名字，Bun 的 fetch 会直接判定
 * 证书不匹配而失败（curl 却能通过），表现就是「明明能抓到却抓不到」。
 */
function siteUrlFromLink(link: string): string {
  try {
    const url = new URL(String(link || '').trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    const host = normalizeSiteHost(url.hostname);
    if (!host) return '';
    return `${url.protocol}//${host}/`;
  } catch {
    return '';
  }
}

/** RSS 订阅里手填的 site_url 同样要归一（可能带尾点、可能只写了域名）。 */
function normalizedSiteUrl(siteUrl: string): string {
  const raw = String(siteUrl || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    const host = normalizeSiteHost(url.hostname);
    if (!host) return '';
    return `${url.protocol}//${host}/`;
  } catch {
    const host = normalizeSiteHost(raw);
    return host ? `https://${host}/` : '';
  }
}

/**
 * 收集要抓图标的站点：RSS 订阅 + 外部聚合条目。
 * 同一个 host 只留一条 —— 同一站点既被 RSS 收又被聚合源收也很常见。
 */
export async function feedIconTargets(): Promise<FeedIconTarget[]> {
  const [subs, items] = await Promise.all([
    many<{ site_url: string }>(
      `select distinct coalesce(site_url, '') as site_url
       from ${table('rss_subscriptions')}
       where coalesce(site_url, '') <> '' and coalesce(site_url, '') <> ''`,
    ).catch(() => [] as { site_url: string }[]),
    many<{ link: string }>(
      `select distinct link from ${table('feed_external_items')}
       where coalesce(link, '') <> ''`,
    ).catch(() => [] as { link: string }[]),
  ]);

  const seen = new Map<string, FeedIconTarget>();
  for (const row of subs) {
    const siteUrl = normalizedSiteUrl(String(row.site_url || ''));
    const host = normalizeSiteHost(siteUrl);
    if (!host || seen.has(host)) continue;
    seen.set(host, { host, siteUrl, source: 'rss' });
  }
  for (const row of items) {
    const siteUrl = siteUrlFromLink(String(row.link || ''));
    const host = normalizeSiteHost(siteUrl);
    if (!host || seen.has(host)) continue;
    seen.set(host, { host, siteUrl, source: 'external' });
  }
  return [...seen.values()];
}

/**
 * 抓一遍订阅源图标。已经抓过的跳过，所以这函数可以放心地反复调用。
 */
export async function refreshFeedIcons(limit = 400): Promise<{
  total: number; ok: number; failed: number; skipped: number; results: FeedIconFetchResult[];
}> {
  const dir = join(config.uploadDir, FEED_ICON_DIR);
  mkdirSync(dir, { recursive: true });

  const targets = await feedIconTargets();
  const pending = targets.filter((target) => !hasFeedIcon(target.host)).slice(0, limit);
  const results: FeedIconFetchResult[] = [];

  const queue = [...pending];
  const workers = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    for (;;) {
      const target = queue.shift();
      if (!target) return;
      try {
        // 先按原地址抓；抓不到再试 www 变体（两个写法常有一个可达）
        let webp = await fetchSiteIcon(target.siteUrl);
        if (!webp) {
          for (const variant of hostVariants(target.host)) {
            if (variant === target.host) continue;
            const protocol = target.siteUrl.startsWith('http') ? target.siteUrl.slice(0, target.siteUrl.indexOf(':')) : 'https';
            webp = await fetchSiteIcon(`${protocol}://${variant}/`);
            if (webp) break;
          }
        }
        if (!webp) {
          results.push({ host: target.host, siteUrl: target.siteUrl, ok: false, error: '未找到可用图标' });
          continue;
        }
        const file = iconFileName(target.host);
        if (!file) {
          results.push({ host: target.host, siteUrl: target.siteUrl, ok: false, error: '域名无法解析' });
          continue;
        }
        await Bun.write(join(dir, file), webp);
        results.push({
          host: target.host,
          siteUrl: target.siteUrl,
          ok: true,
          iconUrl: `/uploads/${FEED_ICON_DIR}/${file}`,
        });
      } catch (err) {
        results.push({
          host: target.host,
          siteUrl: target.siteUrl,
          ok: false,
          error: err instanceof Error ? err.message : '抓取失败',
        });
      }
    }
  });
  await Promise.all(workers);

  const ok = results.filter((item) => item.ok).length;
  return {
    total: targets.length,
    ok,
    failed: results.length - ok,
    skipped: targets.length - pending.length,
    // 成功在前，后台/日志先看到成果
    results: results.sort((a, b) => Number(b.ok) - Number(a.ok)),
  };
}
