import { lookupGeoIpCached, publicIpForGeo } from './geoip';
import { ephemeral } from './store/ephemeral';

export type WeatherLocation = {
  city: string;
  country: string;
  country_code: string;
  latitude: number;
  longitude: number;
  source: string;
};

export type VisitorWeatherResponse = WeatherLocation & {
  temperature: number | null;
  apparent_temperature: number | null;
  humidity: number | null;
  weather_code: number | null;
  is_day: boolean;
  wind_speed: number | null;
  timezone: string;
  time: string;
  fallback: boolean;
  stale: boolean;
};

type OptionReader = (name: string, fallback?: string) => Promise<string>;

function firstText(...values: unknown[]) {
  for (const value of values) {
    const text = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
    if (text) return text;
  }
  return '';
}

function hasCoordinates(location: WeatherLocation) {
  return Number.isFinite(location.latitude) && Number.isFinite(location.longitude)
    && (location.latitude !== 0 || location.longitude !== 0);
}

function normalizeLocation(location: WeatherLocation): WeatherLocation {
  return {
    city: location.city.trim(),
    country: location.country.trim(),
    country_code: location.country_code.trim().toUpperCase(),
    latitude: Number(location.latitude) || 0,
    longitude: Number(location.longitude) || 0,
    source: location.source || 'default',
  };
}

export async function defaultWeatherLocation(optionValue: OptionReader): Promise<WeatherLocation> {
  const lat = Number(await optionValue('azure_sidebar_weather_default_latitude', '31.2304')) || 31.2304;
  const lon = Number(await optionValue('azure_sidebar_weather_default_longitude', '121.4737')) || 121.4737;
  return normalizeLocation({
    city: await optionValue('azure_sidebar_weather_default_city', '上海'),
    country: await optionValue('azure_sidebar_weather_default_country', '中国'),
    country_code: await optionValue('azure_sidebar_weather_default_country_code', 'CN'),
    latitude: lat,
    longitude: lon,
    source: 'default',
  });
}

async function geocodeWeatherLocation(query: string): Promise<WeatherLocation | null> {
  const q = encodeURIComponent(query.trim());
  if (!q) return null;
  const res = await fetch(
    `https://geocoding-api.open-meteo.com/v1/search?name=${q}&count=1&language=zh&format=json`,
    { signal: AbortSignal.timeout(2500) },
  ).catch(() => null);
  if (!res?.ok) return null;
  const payload: any = await res.json().catch(() => ({}));
  const hit = payload.results?.[0];
  if (!hit) return null;
  return normalizeLocation({
    city: firstText(hit.name),
    country: firstText(hit.country),
    country_code: firstText(hit.country_code).toUpperCase(),
    latitude: Number(hit.latitude) || 0,
    longitude: Number(hit.longitude) || 0,
    source: 'visitor',
  });
}

export async function visitorWeatherLocation(
  ip: string,
  optionValue: OptionReader,
): Promise<{ location: WeatherLocation; fallback: boolean }> {
  const publicIp = publicIpForGeo(ip);
  if (!publicIp) {
    return { location: await defaultWeatherLocation(optionValue), fallback: true };
  }

  const provider = await optionValue('ip_geo_provider', 'ipx');
  // 归属地查询是外部接口，超时给短一点：查不到就回落到默认位置，
  // 访客等的是「这个城市什么天气」，不该先替第三方接口的慢买单。
  const geo = await lookupGeoIpCached(publicIp, provider, 1500);
  if (!geo) {
    return { location: await defaultWeatherLocation(optionValue), fallback: true };
  }

  let location = normalizeLocation({
    city: firstText(geo.city, geo.province, geo.country),
    country: geo.country,
    country_code: geo.country_code,
    latitude: geo.latitude,
    longitude: geo.longitude,
    source: 'visitor',
  });

  if (hasCoordinates(location)) {
    return { location, fallback: false };
  }

  const query = [location.city, location.country].filter(Boolean).join(' ').trim();
  if (query) {
    const geocoded = await geocodeWeatherLocation(query);
    if (geocoded && hasCoordinates(geocoded)) {
      if (!geocoded.city) geocoded.city = location.city;
      if (!geocoded.country) geocoded.country = location.country;
      if (!geocoded.country_code) geocoded.country_code = location.country_code;
      return { location: geocoded, fallback: false };
    }
  }

  return { location: await defaultWeatherLocation(optionValue), fallback: true };
}

/**
 * 天气数据的缓存口径。
 *
 * 天气来自 open-meteo 的公网接口，通常要 0.5~1.2 秒。访客第一次落到某个
 * 城市时，这个等待是实打实的 —— 报告实测冷启动 1.198 秒。
 *
 * 所以条目保留得比「新鲜期」长得多：新鲜期内直接用；过期了也先返回旧值
 * （标 stale），同时在后台刷新下一次。这样绝大多数访客拿到的是秒开，
 * 只有「第一次到达某个从未抓过的城市」才需要等。
 */
const WEATHER_FRESH_SECONDS = 1800;
/** 条目在内存里保留多久（比新鲜期长，留给过期后当陈旧值用）。 */
const WEATHER_KEEP_SECONDS = 21600;
/** 单次外部天气请求的超时。 */
const WEATHER_FETCH_TIMEOUT_MS = 2500;

type WeatherCacheEntry = {
  fetchedAt: number;
  data: VisitorWeatherResponse;
};

function parseWeatherEntry(raw: string): WeatherCacheEntry | null {
  try {
    const parsed = JSON.parse(raw) as WeatherCacheEntry;
    if (typeof parsed?.fetchedAt === 'number' && parsed.data) return parsed;
  } catch {
    // 缓存里是旧格式或坏数据，当没有缓存处理
  }
  return null;
}

export async function fetchVisitorWeather(
  location: WeatherLocation,
  optionValue: OptionReader,
): Promise<VisitorWeatherResponse> {
  const normalized = normalizeLocation(location);
  const fallbackBase = await defaultWeatherLocation(optionValue);
  const fallback: VisitorWeatherResponse = {
    ...fallbackBase,
    temperature: null,
    apparent_temperature: null,
    humidity: null,
    weather_code: null,
    is_day: true,
    wind_speed: null,
    timezone: '',
    time: '',
    fallback: normalized.source === 'default',
    stale: true,
  };

  const cacheKey = `weather:${normalized.latitude.toFixed(2)}:${normalized.longitude.toFixed(2)}`;
  const cached = await ephemeral.get(cacheKey);
  if (cached) {
    const entry = parseWeatherEntry(cached);
    if (entry) {
      const fresh = Date.now() - entry.fetchedAt < WEATHER_FRESH_SECONDS * 1000;
      if (!fresh) {
        // 陈旧值先返回，刷新放到后台 —— 访客不用为一次外部调用等一秒。
        void refreshVisitorWeather(cacheKey, normalized, optionValue);
      }
      return {
        ...entry.data,
        ...normalized,
        fallback: entry.data.fallback ?? normalized.source === 'default',
        stale: !fresh,
      };
    }
  }

  const data = await requestVisitorWeather(normalized, optionValue);
  if (!data) return { ...fallback, ...normalized, fallback: true, stale: true };
  await ephemeral.set(cacheKey, JSON.stringify({ fetchedAt: Date.now(), data } satisfies WeatherCacheEntry), WEATHER_KEEP_SECONDS);
  return data;
}

/**
 * 真正去外部接口取一次天气。
 *
 * 失败时返回 null，调用方决定是回落到默认位置还是返回陈旧值。
 */
async function requestVisitorWeather(
  normalized: WeatherLocation,
  optionValue: OptionReader,
): Promise<VisitorWeatherResponse | null> {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${normalized.latitude.toFixed(4)}&longitude=${normalized.longitude.toFixed(4)}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,is_day,wind_speed_10m&timezone=auto&forecast_days=1`;
  const res = await fetch(url, { signal: AbortSignal.timeout(WEATHER_FETCH_TIMEOUT_MS) }).catch(() => null);
  if (!res?.ok) return null;

  const payload: any = await res.json().catch(() => ({}));
  const current = payload.current || {};
  return {
    ...normalized,
    temperature: current.temperature_2m ?? null,
    apparent_temperature: current.apparent_temperature ?? null,
    humidity: current.relative_humidity_2m ?? null,
    weather_code: current.weather_code ?? null,
    is_day: current.is_day !== 0,
    wind_speed: current.wind_speed_10m ?? null,
    timezone: payload.timezone || '',
    time: current.time || '',
    fallback: normalized.source === 'default',
    stale: false,
  };
}

/** 后台刷新：写回缓存，下次访问就是新鲜值。失败就保持旧值。 */
async function refreshVisitorWeather(
  cacheKey: string,
  normalized: WeatherLocation,
  optionValue: OptionReader,
): Promise<void> {
  try {
    const data = await requestVisitorWeather(normalized, optionValue);
    if (!data) return;
    await ephemeral.set(cacheKey, JSON.stringify({ fetchedAt: Date.now(), data } satisfies WeatherCacheEntry), WEATHER_KEEP_SECONDS);
  } catch {
    // 后台刷新失败不影响本次响应
  }
}
