export type GeoProvider = 'ipx' | 'cnip';

export type GeoIpResult = {
  provider: GeoProvider;
  ip: string;
  country_code: string;
  country: string;
  province: string;
  city: string;
  latitude: number;
  longitude: number;
};

function text(value: unknown) {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
}

function numberValue(...values: unknown[]) {
  for (const value of values) {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

export function normalizeGeoProvider(provider: unknown): GeoProvider {
  const value = String(provider || '').trim().toLowerCase();
  return value === 'cnip' || value === 'cnip.io' ? 'cnip' : 'ipx';
}

export function publicIpForGeo(ip: string) {
  const value = ip.trim().replace(/\/\d+$/, '');
  if (!value || value === '127.0.0.1' || value === '::1' || value === 'localhost' || value === 'unknown') return '';
  if (/^(10|127)\./.test(value)) return '';
  if (/^192\.168\./.test(value)) return '';
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(value)) return '';
  if (/^169\.254\./.test(value)) return '';
  if (/^(fc|fd)/i.test(value)) return '';
  return value;
}

export async function lookupCurrentGeoIp(provider: unknown, timeoutMs = 5000): Promise<GeoIpResult | null> {
  const normalized = normalizeGeoProvider(provider);
  const endpoint = normalized === 'cnip'
    ? 'https://api.cnip.io/geoip'
    : 'https://api.ipx.ee/ip';

  try {
    const res = await fetch(endpoint, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const raw = await res.json().catch(() => ({})) as Record<string, unknown>;
    return {
      provider: normalized,
      ip: text(raw.ip),
      country_code: text(raw.country_code || raw.countryCode).toUpperCase(),
      country: text(raw.country),
      province: text(raw.province || raw.region || raw.regionName || raw.state),
      city: text(raw.city),
      latitude: numberValue(raw.latitude, raw.lat),
      longitude: numberValue(raw.longitude, raw.lon, raw.lng),
    };
  } catch {
    return null;
  }
}

export async function lookupGeoIp(ip: string, provider: unknown, timeoutMs = 5000): Promise<GeoIpResult | null> {
  const publicIp = publicIpForGeo(ip);
  if (!publicIp) return null;

  const normalized = normalizeGeoProvider(provider);
  const endpoint = normalized === 'cnip'
    ? `https://api.cnip.io/geoip/${encodeURIComponent(publicIp)}`
    : `https://api.ipx.ee/ip/${encodeURIComponent(publicIp)}`;

  try {
    const res = await fetch(endpoint, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const raw = await res.json().catch(() => ({})) as Record<string, unknown>;
    return {
      provider: normalized,
      ip: text(raw.ip),
      country_code: text(raw.country_code || raw.countryCode).toUpperCase(),
      country: text(raw.country),
      province: text(raw.province || raw.region || raw.regionName || raw.state),
      city: text(raw.city),
      latitude: numberValue(raw.latitude, raw.lat),
      longitude: numberValue(raw.longitude, raw.lon, raw.lng),
    };
  } catch {
    return null;
  }
}

/**
 * GeoIP 查询的进程内缓存。
 *
 * 问题：每次页面访问都可能触发一次第三方 GeoIP 调用（ipx.ee / cnip.io）——
 * 那是**外部 API**，而且访客的 IP 高度重复（同一个 IP 一天来十几次），
 * 每次都去问一遍等于把同一个答案重复要十几次。
 *
 * 缓存 key 是「provider + IP」，TTL 给一天：IP 的归属地一天之内不会变，
 * 而访客的 IP 集合在一天里高度重叠，命中率很高。
 *
 * 缓存的是**成功的结果**。失败不缓存 —— 否则第三方挂掉的那几分钟里，
 * 失败结果会被反复复用，把一次临时故障放大成持续故障。
 */
const GEO_CACHE_TTL_MS = 24 * 60 * 60_000;
const GEO_CACHE_MAX = 5000;

/**
 * 失败结果的缓存时间。
 *
 * 成功结果缓存一天，失败结果只缓存一分钟 —— 一分钟足够压掉「同一个 IP 在
 * 同一秒里重复触发」造成的请求风暴，又短到不会把第三方的一次临时故障
 * 放大成持续故障（这是不缓存失败结果的原因，所以失败缓存的 TTL 必须小）。
 */
const GEO_FAILURE_TTL_MS = 60_000;

const geoCache = new Map<string, { value: GeoIpResult | null; expiresAt: number }>();

function geoCacheGet(provider: GeoProvider, ip: string): GeoIpResult | null | undefined {
  const hit = geoCache.get(`${provider}:${ip}`);
  if (!hit) return undefined;
  if (hit.expiresAt <= Date.now()) {
    geoCache.delete(`${provider}:${ip}`);
    return undefined;
  }
  return hit.value;
}

function geoCacheSet(provider: GeoProvider, ip: string, value: GeoIpResult | null) {
  if (geoCache.size >= GEO_CACHE_MAX) {
    // Map 按插入顺序迭代，最早的先淘汰。
    const oldest = geoCache.keys().next();
    if (!oldest.done) geoCache.delete(oldest.value);
  }
  const ttl = value ? GEO_CACHE_TTL_MS : GEO_FAILURE_TTL_MS;
  geoCache.set(`${provider}:${ip}`, { value, expiresAt: Date.now() + ttl });
}

/** 供测试用：清空 GeoIP 缓存。 */
export function resetGeoIpCache() {
  geoCache.clear();
}

/**
 * 带缓存的 GeoIP 查询。
 *
 * 命中缓存时不发任何外部请求；未命中时查一次并写入缓存。
 */
export async function lookupGeoIpCached(ip: string, provider: unknown, timeoutMs = 5000): Promise<GeoIpResult | null> {
  const publicIp = publicIpForGeo(ip);
  if (!publicIp) return null;
  const normalized = normalizeGeoProvider(provider);
  const cached = geoCacheGet(normalized, publicIp);
  if (cached !== undefined) return cached;
  const result = await lookupGeoIp(publicIp, normalized, timeoutMs);
  geoCacheSet(normalized, publicIp, result);
  return result;
}
