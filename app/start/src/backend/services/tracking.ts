import { createHash } from 'node:crypto';
import { isBotUa } from '../bot-detect';
import { table } from '../config';
import { sql } from '../db/client';
import { exec, many, nowUnix, one } from '../db/helpers';
import { optionValue } from '../db/options';
import { lookupGeoIpCached } from '../geoip';
import { gravatarUrl } from '../public-post-fields';
import { requestIp } from '../request-ip';
import { ephemeral } from '../store/ephemeral';
import { parsePermalinkPath } from './permalink';
import { publicVisitorAlias } from './visitor-identity';

export { requestIp };

export const PAGE_VIEW_DEDUP_SECONDS = 30;
export const PAGE_VIEW_RATE_WINDOW_SECONDS = 60;
export const PAGE_VIEW_RATE_LIMIT = 8;
export const PAGE_VIEW_IP_RATE_LIMIT = 30;
export const PAGE_VIEW_BLOCK_SECONDS = 3600;

export type PageViewGateCounts = {
  duplicate: number;
  recent: number;
  recentIp: number;
};

export function pageViewGateReason(counts: PageViewGateCounts) {
  if (counts.duplicate > 0) return 'duplicate';
  if (counts.recent >= PAGE_VIEW_RATE_LIMIT) return 'behavior_rate';
  if (counts.recentIp >= PAGE_VIEW_IP_RATE_LIMIT) return 'ip_rate';
  return '';
}

function analyticsKey(kind: string, value: string) {
  return `analytics:${kind}:${createHash('sha256').update(value).digest('hex')}`;
}

export type ReadVisitor = { ip: string; ua: string };

export function readVisitorFromRequest(request: Request): ReadVisitor {
  return { ip: requestIp(request), ua: request.headers.get('user-agent') || '' };
}

// Compatibility for old SSR callers: reads never record visits.
export async function bumpPostViewOnRead(_postId: number, _visitor: ReadVisitor) {
  return false;
}

// Compatibility for old SSR callers: renders never record visits.
export function bumpSiteViewOnRender(_ua: string) {}

async function pageViewGate(identity: string, ip: string, path: string, now: number) {
  const identityBlockKey = analyticsKey('block:identity', identity);
  const ipBlockKey = analyticsKey('block:ip', ip);
  if (await ephemeral.get(identityBlockKey) || await ephemeral.get(ipBlockKey)) return 'behavior_blocked';

  const duplicateKey = analyticsKey('dedup', `${identity}\0${path}`);
  if (await ephemeral.get(duplicateKey)) return 'duplicate';

  const identitySql = `coalesce(nullif(visitor_id,''),nullif(fingerprint,''),ip)`;
  const counts = await one<{ duplicate: string; recent: string; recent_ip: string }>(
    `select
       count(*) filter (where path=$2 and ${identitySql}=$1 and created_at >= $3)::text as duplicate,
       count(*) filter (where ${identitySql}=$1)::text as recent,
       count(*) filter (where ip=$5)::text as recent_ip
     from ${table('access_logs')}
     where created_at >= $4 and (${identitySql}=$1 or ip=$5)`,
    [identity, path, now - PAGE_VIEW_DEDUP_SECONDS, now - PAGE_VIEW_RATE_WINDOW_SECONDS, ip],
  ).catch(() => null);
  const reason = pageViewGateReason({
    duplicate: Number(counts?.duplicate || 0),
    recent: Number(counts?.recent || 0),
    recentIp: Number(counts?.recent_ip || 0),
  });
  if (reason === 'behavior_rate') {
    await ephemeral.set(identityBlockKey, '1', PAGE_VIEW_BLOCK_SECONDS);
    return reason;
  }
  if (reason === 'ip_rate') {
    await ephemeral.set(ipBlockKey, '1', PAGE_VIEW_BLOCK_SECONDS);
    return reason;
  }
  if (reason) return reason;

  await ephemeral.set(duplicateKey, '1', PAGE_VIEW_DEDUP_SECONDS);
  return '';
}

function maskIp(ip: string) {
  if (ip.includes('.')) {
    const parts = ip.split('.');
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.*.*`;
  }
  if (ip.includes(':')) {
    const parts = ip.split(':').filter(Boolean);
    if (parts.length > 1) return `${parts[0]}:${parts[1]}::*`;
  }
  return ip;
}

function parseUa(ua: string) {
  const lower = ua.toLowerCase();
  const device = /mobile|iphone|android/.test(lower) ? 'Mobile' : /ipad|tablet/.test(lower) ? 'Tablet' : 'Desktop';
  const browser = lower.includes('edg/') ? 'Edge'
    : lower.includes('chrome/') ? 'Chrome'
      : lower.includes('safari/') && !lower.includes('chrome/') ? 'Safari'
        : lower.includes('firefox/') ? 'Firefox'
          : lower.includes('curl') ? 'curl' : '';
  const os = lower.includes('iphone') || lower.includes('ipad') ? 'iOS'
    : lower.includes('windows') ? 'Windows'
      : lower.includes('mac os') || lower.includes('macintosh') ? 'macOS'
        : lower.includes('android') ? 'Android'
          : lower.includes('linux') ? 'Linux' : 'Other';
  return { device, browser, os };
}

function decodedHeader(request: Request, name: string) {
  const value = String(request.headers.get(name) || '').trim();
  try { return decodeURIComponent(value); } catch { return value; }
}

/**
 * 国家代码 → 中文名。
 *
 * 写入口径必须统一成「名称 + 两位大写代码」：实时上报、GeoIP 补录、跑批
 * 三处各写各的，同一个国家就会在统计里裂成两行（`中国|cn` 和 `中国|CN`）。
 * 代码一律大写两位，名称一律取这张表 —— 表里没有的代码退回调用方给的名字。
 */
const COUNTRY_NAMES: Record<string, string> = {
  AE: '阿联酋', AR: '阿根廷', AT: '奥地利', AU: '澳大利亚', BE: '比利时', BG: '保加利亚',
  BR: '巴西', CA: '加拿大', CH: '瑞士', CL: '智利', CN: '中国', CO: '哥伦比亚', CZ: '捷克',
  DE: '德国', DK: '丹麦', EE: '爱沙尼亚', EG: '埃及', ES: '西班牙', FI: '芬兰', FR: '法国',
  GB: '英国', GR: '希腊', HK: '中国香港', HR: '克罗地亚', HU: '匈牙利',
  // ID 是印度尼西亚（Indonesia），IN 才是印度（India）。
  // 以前这里写的是 ID: '印度' —— 印尼的访问全被算成印度，
  // 于是统计里「印度」虚高、真正的印尼一个都没有。
  ID: '印度尼西亚', IN: '印度',
  IE: '爱尔兰', IL: '以色列', IR: '伊朗', IS: '冰岛', IT: '意大利', JP: '日本',
  KE: '肯尼亚', KR: '韩国', KW: '科威特', KZ: '哈萨克斯坦', LT: '立陶宛', LU: '卢森堡',
  LV: '拉脱维亚', MA: '摩洛哥', MX: '墨西哥', MY: '马来西亚', NG: '尼日利亚', NL: '荷兰',
  NO: '挪威', NZ: '新西兰', PE: '秘鲁', PH: '菲律宾', PL: '波兰', PT: '葡萄牙', QA: '卡塔尔',
  RO: '罗马尼亚', RS: '塞尔维亚', RU: '俄罗斯', SA: '沙特阿拉伯', SE: '瑞典', SG: '新加坡',
  SI: '斯洛文尼亚', SK: '斯洛伐克', TH: '泰国', TR: '土耳其', TW: '中国台湾', UA: '乌克兰',
  US: '美国', VN: '越南', ZA: '南非',
};

export type CountryPair = { code: string; name: string };

/**
 * 把「代码 + 名称」归一成统一口径：两位大写代码 + 固定名称。
 *
 * 代码不是两位字母时按「没有代码」处理（名称照旧保留）—— 统计维度里
 * 混进 `ZZ`、`T1` 这种值只会让同一个国家再多裂一行。
 */
export function normalizeCountryPair(code: unknown, name?: unknown): CountryPair {
  const raw = String(code || '').trim().toUpperCase();
  const normalizedCode = /^[A-Z]{2}$/.test(raw) ? raw : '';
  const fallbackName = String(name || '').trim().slice(0, 100);
  const canonical = normalizedCode ? COUNTRY_NAMES[normalizedCode] || '' : '';
  return {
    code: normalizedCode,
    name: canonical || fallbackName || normalizedCode,
  };
}

function ipv4ToInt(ip: string) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    const number = Number(part);
    if (!Number.isInteger(number) || number < 0 || number > 255) return null;
    value = value * 256 + number;
  }
  return value;
}

/** 地址是否落在可信代理名单里（精确地址或 CIDR 网段）。 */
export function ipMatchesTrustedProxy(ip: string, entry: string) {
  const target = String(ip || '').trim();
  const rule = String(entry || '').trim();
  if (!target || !rule) return false;
  if (!rule.includes('/')) return target === rule;
  const [network, bitsRaw] = rule.split('/');
  const bits = Number(bitsRaw);
  const networkValue = ipv4ToInt(network);
  const targetValue = ipv4ToInt(target);
  if (networkValue === null || targetValue === null) return false;
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((targetValue & mask) >>> 0) === ((networkValue & mask) >>> 0);
}

/**
 * 请求的对端地址。
 *
 * 应用永远只看到本机反代转过来的请求，真正的对端地址由反代用
 * `header_up X-Real-IP {remote_host}` 盖回来（仓库的 Caddy 模板就是这么配的）。
 * 没有反代时这个头是访客自己带的 —— 所以「可信代理」判定必须再叠一层名单，
 * 不能只看这个头。
 */
export function peerAddress(request: Request) {
  const raw = String(request.headers.get('x-real-ip') || '').trim();
  const candidate = raw.replace(/^"|"$/g, '').replace(/^\[([^\]]+)](:\d+)?$/, '$1');
  return candidate;
}

/**
 * 可信代理名单（ul_options.trusted_proxies，逗号或空白分隔）。
 *
 * 默认空 = 谁都不信。geo 头（CF-IPCountry / x-vercel-ip-country / cf-region …）
 * 客户端可以自己带，不校验就等于让访客往统计里随便写国家码。
 */
export async function trustedProxyEntries() {
  const raw = String(await optionValue('trusted_proxies', '')).trim();
  return raw.split(/[\s,;]+/).map((item) => item.trim()).filter(Boolean);
}

/** 对端地址是否落在可信代理名单里（名单为空 = 谁都不信）。 */
export function isTrustedProxyPeer(request: Request, entries: string[]) {
  if (!entries.length) return false;
  const peer = peerAddress(request);
  if (!peer) return false;
  return entries.some((entry) => ipMatchesTrustedProxy(peer, entry));
}

export async function isTrustedProxyRequest(request: Request) {
  return isTrustedProxyPeer(request, await trustedProxyEntries());
}

/**
 * 从请求头读属地。
 *
 * 只有请求来自可信代理时才采信 —— 见 isTrustedProxyRequest。
 */
export function geoHeaders(request: Request, trusted: boolean) {
  if (!trusted) {
    return { country: '', countryName: '', region: '', city: '', latitude: 0, longitude: 0 };
  }
  const rawCountry = String(request.headers.get('cf-ipcountry') || request.headers.get('x-vercel-ip-country') || '').trim();
  const { code, name } = normalizeCountryPair(rawCountry);
  const region = String(request.headers.get('x-vercel-ip-country-region') || request.headers.get('cf-region') || '').trim().slice(0, 100);
  const city = (decodedHeader(request, 'x-vercel-ip-city') || decodedHeader(request, 'cf-ipcity')).slice(0, 100);
  const latitude = Number(request.headers.get('x-vercel-ip-latitude') || request.headers.get('cf-iplatitude') || 0);
  const longitude = Number(request.headers.get('x-vercel-ip-longitude') || request.headers.get('cf-iplongitude') || 0);
  return { country: code, countryName: name, region, city, latitude: Number.isFinite(latitude) ? latitude : 0,
    longitude: Number.isFinite(longitude) ? longitude : 0 };
}

async function siteDate(value = new Date()) {
  const timeZone = (await optionValue('site_timezone', 'Asia/Shanghai')).trim() || 'Asia/Shanghai';
  try {
    const parts = new Intl.DateTimeFormat('en', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(value);
    const get = (type: string) => parts.find((part) => part.type === type)?.value || '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    return value.toISOString().slice(0, 10);
  }
}

async function trackedPostTarget(path: string) {
  const structure = await optionValue('permalink_structure', '/posts/%postname%').catch(() => '/posts/%postname%');
  const parsed = parsePermalinkPath(path, structure) || (structure === '/posts/%postname%' ? null : parsePermalinkPath(path, '/posts/%postname%'));
  if (!parsed) return null;
  if (Number(parsed.displayId || 0) > 0) return { column: 'display_id' as const, value: Number(parsed.displayId) };
  if (Number(parsed.id || 0) > 0) return { column: 'id' as const, value: Number(parsed.id) };
  if (parsed.slug) return { column: 'slug' as const, value: parsed.slug };
  return null;
}

async function enrichAccessGeo(logId: number, ip: string) {
  if (!logId) return;
  try {
    const provider = await optionValue('ip_geo_provider', 'ipx');
    const payload = await lookupGeoIpCached(ip, provider, 5000);
    const rawCountry = String(payload?.country_code || '').trim()
      || (/^[A-Za-z]{2}$/.test(String(payload?.country || '').trim()) ? String(payload?.country || '').trim() : '');
    // 与实时上报同一套口径：代码两位大写，名称固定。
    const { code, name } = normalizeCountryPair(rawCountry, payload?.country);
    if (!code) return;
    const created = await one<{ created_at: number; country: string }>(
      `select created_at, coalesce(country,'') as country from ${table('access_logs')} where id = $1`, [logId],
    ).catch(() => null);
    await exec(
      `update ${table('access_logs')}
       set country=case when coalesce(country,'')='' then $1 else country end,
           country_name=case when coalesce(country_name,'')='' then $2 else country_name end,
           region=case when coalesce(region,'')='' then $3 else region end,
           city=case when coalesce(city,'')='' then $4 else city end,
           latitude=case when coalesce(latitude,0)=0 then $5 else latitude end,
           longitude=case when coalesce(longitude,0)=0 then $6 else longitude end where id=$7`,
      [code, name, String(payload?.province || '').slice(0, 100),
        String(payload?.city || '').slice(0, 100), Number(payload?.latitude || 0) || 0, Number(payload?.longitude || 0) || 0, logId],
    ).catch(() => {});
    if (created?.created_at && !created.country) {
      await exec(
        `insert into ${table('stats_daily')} (date, dimension, dim_value, dim_extra, visits, unique_visitors)
         values ($1::date, 'country', $2, $3, 1, 0)
         on conflict (date, dimension, dim_value, dim_extra) do update set visits=${table('stats_daily')}.visits+1`,
        [await siteDate(new Date(Number(created.created_at) * 1000)), name, code],
      ).catch(() => {});
    }
  } catch {
    // GeoIP enrichment is best-effort.
  }
}

export async function trackPageView(request: Request, input: Record<string, unknown>) {
  const path = String(input.path || '/').slice(0, 500);
  const ip = requestIp(request);
  const visitorId = String(input.visitor_id || '').slice(0, 64);
  const fingerprint = String(input.fingerprint || '').slice(0, 64);
  const visitor = visitorId || fingerprint || ip;
  const ua = request.headers.get('user-agent') || '';
  if (isBotUa(ua)) return { tracked: false, reason: 'bot' };
  const parsed = parseUa(ua);
  const referer = String(input.referer || request.headers.get('referer') || '').slice(0, 500);
  let refererHost = '';
  try { refererHost = referer ? new URL(referer).host : ''; } catch { refererHost = ''; }
  const geo = geoHeaders(request, await isTrustedProxyRequest(request));
  const now = nowUnix();
  const gateReason = await pageViewGate(visitor, ip, path, now);
  if (gateReason) return { tracked: false, reason: gateReason };
  const today = await siteDate(new Date(now * 1000));
  const postTarget = await trackedPostTarget(path);
  const dimensions: Array<[string, string, string]> = [
    ['browser', parsed.browser || 'Unknown', ''], ['os', parsed.os || 'Unknown', ''], ['device', parsed.device || 'Unknown', ''],
  ];
  if (geo.countryName || geo.country) dimensions.push(['country', geo.countryName || geo.country, geo.country || '']);
  let accessLogId = 0;
  let suppressedReason = '';
  try {
    await sql.begin(async (tx) => {
      await tx.unsafe(`select pg_advisory_xact_lock(hashtextextended($1,0))`, [`analytics:${visitor}`]);
      const duplicateRows = await tx.unsafe<{ exists: boolean }[]>(
        `select exists(
           select 1 from ${table('access_logs')}
           where path=$2 and coalesce(nullif(visitor_id,''),nullif(fingerprint,''),ip)=$1 and created_at >= $3
         ) as exists`,
        [visitor, path, now - PAGE_VIEW_DEDUP_SECONDS],
      );
      if (duplicateRows[0]?.exists) {
        suppressedReason = 'duplicate';
        return;
      }
      const siteVisitorRows = await tx.unsafe<{ inserted: boolean }[]>(
        `insert into ${table('stats_visitor_dates')} (visitor_id, date) values ($1, $2::date)
         on conflict (visitor_id, date) do update set visitor_id=excluded.visitor_id returning (xmax=0) as inserted`, [visitor, today],
      );
      const uniqueInc = siteVisitorRows[0]?.inserted ? 1 : 0;
      const accessRows = await tx.unsafe<{ id: number }[]>(
        `insert into ${table('access_logs')}
         (ip, ip_masked, path, method, referer, referer_host, user_agent, device_type, browser, os,
          country, country_name, region, city, latitude, longitude, created_at, visitor_id, fingerprint)
         values ($1,$2,$3,'GET',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) returning id`,
        [ip, maskIp(ip), path, referer, refererHost, ua, parsed.device, parsed.browser, parsed.os, geo.country, geo.countryName,
          geo.region, geo.city, geo.latitude, geo.longitude, now, visitorId, fingerprint],
      );
      accessLogId = Number(accessRows[0]?.id || 0);
      await tx.unsafe(
        `update ${table('stats_global')} set total_views=total_views+1, total_uniques=total_uniques+$2,
         first_event_at=case when first_event_at=0 then $1 else first_event_at end, updated_at=$1 where id=1`, [now, uniqueInc],
      );
      await tx.unsafe(
        `insert into ${table('stats_daily')} (date, dimension, dim_value, visits, unique_visitors)
         values ($1::date, '_total', '', 1, $2)
         on conflict (date, dimension, dim_value, dim_extra) do update set
           visits=${table('stats_daily')}.visits+1, unique_visitors=${table('stats_daily')}.unique_visitors+excluded.unique_visitors`,
        [today, uniqueInc],
      );
      // 维度一次写完。
      //
      // 以前是逐维度一条 INSERT（3~4 个维度 = 3~4 次串行往返，一次浏览
      // 光写统计就要 8~11 次往返）。现在合并成一条多值 upsert：维度名与
      // 值全部走占位符，不拼进 SQL 文本。
      //
      // 冲突键是 (date, dimension, dim_value, dim_extra)：同一批里各维度
      // 的 dimension 名不同，不会互相撞。
      if (dimensions.length) {
        await tx.unsafe(
          `insert into ${table('stats_daily')} (date, dimension, dim_value, dim_extra, visits, unique_visitors)
           select $1::date, d.dimension, d.dim_value, d.dim_extra, 1, $2::int
           from unnest($3::text[], $4::text[], $5::text[]) as d(dimension, dim_value, dim_extra)
           on conflict (date, dimension, dim_value, dim_extra) do update set
             visits=${table('stats_daily')}.visits+1,
             unique_visitors=${table('stats_daily')}.unique_visitors+excluded.unique_visitors`,
          [
            today,
            uniqueInc,
            dimensions.map(([dimension]) => dimension),
            dimensions.map(([, value]) => value),
            dimensions.map(([, , extra]) => extra),
          ],
        );
      }      if (postTarget) {
        const postRows = await tx.unsafe<{ id: number }[]>(
          `update ${table('posts')} set view_count=coalesce(view_count,0)+1
           where ${postTarget.column}=$1 and type='post' and status='publish' and deleted_at=0 returning id`,
          [postTarget.value],
        );
        const postId = Number(postRows[0]?.id || 0);
        if (postId > 0) {
          const postVisitorRows = await tx.unsafe<{ inserted: boolean }[]>(
            `insert into ${table('stats_visitor_post_dates')} (visitor_id, post_id, date) values ($1,$2,$3::date)
             on conflict (visitor_id, post_id, date) do update set visitor_id=excluded.visitor_id returning (xmax=0) as inserted`,
            [visitor, postId, today],
          );
          await tx.unsafe(
            `insert into ${table('stats_post_daily')} (post_id, date, views, unique_visitors) values ($1,$2::date,1,$3)
             on conflict (post_id, date) do update set views=${table('stats_post_daily')}.views+1,
               unique_visitors=${table('stats_post_daily')}.unique_visitors+excluded.unique_visitors`,
            [postId, today, postVisitorRows[0]?.inserted ? 1 : 0],
          );
        }
      }
    });
  } catch (error) {
    console.error('[analytics] track write failed', error);
    return { tracked: false, reason: 'write_failed' };
  }
  if (!accessLogId) return { tracked: false, reason: suppressedReason || 'duplicate' };
  if (accessLogId && (!geo.country || !geo.latitude || !geo.longitude)) void enrichAccessGeo(accessLogId, ip);
  if (visitor) await ephemeral.set(`online:${visitor}`, JSON.stringify({ visitor_id: visitor, ip, path, ts: now,
    country_code: geo.country, city: geo.city }), 300);
  return { tracked: true };
}

export async function trackDuration(request: Request, input: Record<string, unknown>) {
  const duration = Math.max(0, Math.min(86400, Number(input.duration || 0)));
  const path = String(input.path || '').slice(0, 500);
  if (duration > 0 && path) {
    await exec(
      `update ${table('access_logs')} set duration=greatest(coalesce(duration,0),$1)
       where id=(select id from ${table('access_logs')} where ip=$2 and path=$3 order by created_at desc,id desc limit 1)`,
      [duration, requestIp(request), path],
    ).catch(() => {});
  }
  return null;
}

/**
 * 在线访客的明细（批量查完的一份快照）。
 *
 * 身份与属地都是**批查**：3 条 SQL 拿全部在线访客，而不是每人 2-3 条。
 * 后台的「在线访客」面板以前是逐人发 SQL（每人 1~3 条），在线人数一多
 * 就是几百上千次串行往返 —— 而这份逻辑的批量化版本一直都在（公开版）。
 * 现在两边共用这一份实现。
 */
export type OnlineVisitorRow = {
  visitor_id: string;
  path: string;
  ts: number;
  ip: string;
  name: string;
  avatar: string;
  country: string;
  country_code: string;
  region: string;
  city: string;
};

export async function collectOnlineVisitors(avatarSize = 64, signal?: AbortSignal): Promise<OnlineVisitorRow[]> {
  const keys = await ephemeral.scan('online:');
  const raw = (await Promise.all(keys.map(async (key) => {
    try { return JSON.parse(await ephemeral.get(key) || '{}') as Record<string, unknown>; } catch { return null; }
  }))).filter(Boolean) as Record<string, unknown>[];
  if (!raw.length) return [];

  const visitorIds = [...new Set(raw.map((item) => String(item.visitor_id || '')).filter(Boolean))];
  const ips = [...new Set(raw.map((item) => String(item.ip || '')).filter(Boolean))];

  const [namedByVisitor, namedByIp, geoRows] = await Promise.all([
    visitorIds.length
      ? many<{ visitor_id: string; author_name: string; author_email: string }>(
        `select distinct on (visitor_id) visitor_id, author_name, coalesce(author_email,'') as author_email
         from ${table('comments')} where visitor_id = any($1::text[]) and visitor_id != ''
         order by visitor_id, created_at desc, id desc`, [visitorIds], signal,
      ).catch(() => [])
      : Promise.resolve([]),
    ips.length
      ? many<{ author_ip: string; author_name: string; author_email: string }>(
        `select distinct on (author_ip) author_ip::text as author_ip, author_name, coalesce(author_email,'') as author_email
         from ${table('comments')} where author_ip = any($1::inet[]) and author_ip is not null
         order by author_ip, created_at desc, id desc`, [ips], signal,
      ).catch(() => [])
      : Promise.resolve([]),
    ips.length
      ? many<{ ip: string; country: string; country_code: string; region: string; city: string }>(
        `select distinct on (ip) ip, coalesce(country_name,'') as country, coalesce(country,'') as country_code,
                coalesce(region,'') as region, coalesce(city,'') as city
         from ${table('access_logs')} where ip = any($1::text[]) and coalesce(country,'') != ''
         order by ip, created_at desc, id desc`, [ips], signal,
      ).catch(() => [])
      : Promise.resolve([]),
  ]);

  const nameByVisitor = new Map(namedByVisitor.map((row) => [String(row.visitor_id || ''), row]));
  const nameByIp = new Map(namedByIp.map((row) => [String(row.author_ip || '').split('/')[0], row]));
  const geoByIp = new Map(geoRows.map((row) => [String(row.ip || ''), row]));

  return raw.map((item) => {
    const visitorId = String(item.visitor_id || '');
    const ip = String(item.ip || '');
    const comment = (visitorId ? nameByVisitor.get(visitorId) : null) || (ip ? nameByIp.get(ip) : null);
    const geo = ip ? geoByIp.get(ip) : null;
    return {
      visitor_id: visitorId,
      path: String(item.path || ''),
      ts: Number(item.ts || 0),
      ip,
      name: comment?.author_name || '',
      avatar: comment?.author_email ? gravatarUrl(comment.author_email, avatarSize) : '',
      country: geo?.country || '',
      country_code: geo?.country_code || String(item.country_code || ''),
      region: geo?.region || '',
      city: geo?.city || String(item.city || ''),
    };
  });
}

/**
 * 页脚的「当前在线」明细。
 *
 * 2026-08-12 那次重构（页脚在线访客只留人数）把这个接口改成了永远返回空数组，
 * 而 ShanYing 主题的弹层 UI 一直在等这份数据 → 面板里永远是「0 人 / 暂无在线
 * 访客」，底部的「N 人在线」却是有数的，两边对不上。2026-12-11 按站点主人要求
 * 恢复明细。
 *
 * 对外公开的字段只有：昵称（评论表能对上就显示昵称，否则匿名访客）、头像
 * （gravatar）、属地（国家 / 城市）、脱敏 IP。**不返回访客当前正在看的页面**，
 * 完整 IP 也不外发 —— 那是原始地址。
 *
 * 访客标识也不外发：它现在是「老访客免审」那条判定里要比对签名的东西，
 * 原样挂到公网上等于把别人的钥匙发出去。对外给的是它的公开别名（同一个
 * 访客每次拿到同一个别名，外面的人推不出原值）。
 */
/**
 * 对外的在线访客条目。
 *
 * 访客标识换成公开别名：它现在是「老访客免审」那条判定里要比对签名的
 * 东西，原样挂到公网上等于把别人的钥匙发出去。其余字段按对外口径给 ——
 * IP 只给脱敏值，页面路径根本不给。
 */
export function toPublicOnlineVisitor(row: OnlineVisitorRow) {
  return {
    visitor_id: publicVisitorAlias(row.visitor_id),
    ts: row.ts,
    ip_masked: row.ip ? maskIp(row.ip) : '',
    name: row.name,
    avatar: row.avatar,
    country: row.country,
    country_code: row.country_code,
    region: row.region,
    city: row.city,
  };
}

export async function publicOnlineVisitors() {
  const enabled = !['0', 'false'].includes((await optionValue('show_online_visitors', '1')).toLowerCase());
  if (!enabled) return { count: 0, online: [], enabled: false };
  const rows = await collectOnlineVisitors(64);
  const online = rows.map((row) => toPublicOnlineVisitor(row));
  return { count: online.length, online, enabled: true };
}

/** Public footer summary: count plus coarse location, without visitor identities or IPs. */
export async function publicOnlineSummary() {
  const enabled = !['0', 'false'].includes((await optionValue('show_online_visitors', '1')).toLowerCase());
  if (!enabled) return { count: 0, latest: null, enabled: false };
  const [keys, latest] = await Promise.all([
    ephemeral.scan('online:').catch(() => [] as string[]),
    one<{ country_code: string; country: string; region: string; city: string }>(
      `select coalesce(country,'') as country_code, coalesce(country_name,'') as country,
              coalesce(region,'') as region, coalesce(city,'') as city
       from ${table('access_logs')} where coalesce(country,'') != ''
       order by created_at desc, id desc limit 1`,
    ).catch(() => null),
  ]);
  return { count: keys.length, latest, enabled: true };
}
