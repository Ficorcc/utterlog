/**
 * 后台高德地图 JS API 2.0 加载器与坐标校正。
 *
 * 与前台 `app/start/src/web/lib/map-coords.ts` 保持同一套 WGS-84 → GCJ-02 算法：
 * 站点访问日志经 IP 地理编码得到的是 WGS-84，高德底图在中国大陆要求 GCJ-02，
 * 境外坐标原样返回。
 */

type AmapGlobal = {
  Map: new (container: HTMLElement, options: Record<string, unknown>) => any;
  Marker: new (options: Record<string, unknown>) => any;
  InfoWindow: new (options: Record<string, unknown>) => any;
  Pixel: new (x: number, y: number) => any;
  Loader?: { load: (options: Record<string, unknown>) => Promise<AmapGlobal> };
};

declare global {
  interface Window {
    AMap?: AmapGlobal;
    AMapLoader?: AmapGlobal['Loader'];
    _AMapSecurityConfig?: { securityJsCode?: string };
  }
}

let loaderPromise: Promise<void> | null = null;

export function loadAmapLoader(): Promise<void> {
  if (loaderPromise) return loaderPromise;
  loaderPromise = new Promise((resolve, reject) => {
    if (window.AMapLoader) return resolve();
    const script = document.createElement('script');
    script.src = 'https://webapi.amap.com/loader.js';
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      loaderPromise = null;
      reject(new Error('高德地图加载器加载失败'));
    };
    document.head.appendChild(script);
  });
  return loaderPromise;
}

export function loadAmap(apiKey: string, securityCode: string): Promise<AmapGlobal> {
  return loadAmapLoader().then(() => {
    if (!window.AMapLoader) throw new Error('高德地图加载器不可用');
    // 2021-12-02 之后申请的高德 Key 必须配合安全密钥，且要在 load 之前设置。
    window._AMapSecurityConfig = securityCode ? { securityJsCode: securityCode } : {};
    return window.AMapLoader.load({ key: apiKey, version: '2.0' });
  });
}

const PI = Math.PI;
const A = 6378245.0;
const EE = 0.00669342162296594323;

function outOfChina(lng: number, lat: number): boolean {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
}

function transformLat(x: number, y: number): number {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += (20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0 / 3.0;
  ret += (20.0 * Math.sin(y * PI) + 40.0 * Math.sin(y / 3.0 * PI)) * 2.0 / 3.0;
  ret += (160.0 * Math.sin(y / 12.0 * PI) + 320 * Math.sin(y * PI / 30.0)) * 2.0 / 3.0;
  return ret;
}

function transformLng(x: number, y: number): number {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += (20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0 / 3.0;
  ret += (20.0 * Math.sin(x * PI) + 40.0 * Math.sin(x / 3.0 * PI)) * 2.0 / 3.0;
  ret += (150.0 * Math.sin(x / 12.0 * PI) + 300.0 * Math.sin(x / 30.0 * PI)) * 2.0 / 3.0;
  return ret;
}

export function wgs84ToGcj02(lng: number, lat: number): [number, number] {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return [lng, lat];
  if (outOfChina(lng, lat)) return [lng, lat];
  const dLatRaw = transformLat(lng - 105.0, lat - 35.0);
  const dLngRaw = transformLng(lng - 105.0, lat - 35.0);
  const radLat = lat / 180.0 * PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  const dLat = (dLatRaw * 180.0) / ((A * (1 - EE)) / (magic * sqrtMagic) * PI);
  const dLng = (dLngRaw * 180.0) / (A / sqrtMagic * Math.cos(radLat) * PI);
  return [lng + dLng, lat + dLat];
}
