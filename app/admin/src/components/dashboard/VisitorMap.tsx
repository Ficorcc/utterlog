'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Globe } from 'lucide-react';
import 'mapbox-gl/dist/mapbox-gl.css';
import api, { optionsApi } from '@/lib/api';
import { loadAmap, wgs84ToGcj02 } from '@/lib/amap';
import { firstReadyMap, type MapAdapter } from '@/lib/map-race';

interface MapPoint {
  lat: number;
  lon: number;
  country: string;
  city: string;
  code: string;
  count: number;
}

interface Cluster {
  wgs: [number, number];
  gcj: [number, number];
  code: string;
  country: string;
  cities: string[];
  count: number;
}

type VisitorAdapter = MapAdapter & {
  render: (clusters: Cluster[], online: any[]) => void;
  resize: () => void;
};

function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clusterPoints(points: MapPoint[]): Cluster[] {
  const grouped = new Map<string, Cluster>();
  for (const p of points) {
    const lat = Number(p.lat);
    const lon = Number(p.lon);
    const count = Number(p.count);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(count) || (lat === 0 && lon === 0) || count <= 0) continue;
    const gcj = wgs84ToGcj02(lon, lat);
    // 约 11 km 网格聚合，避免同一城市多个坐标点互相覆盖；Mapbox 用 WGS-84，高德用 GCJ-02
    const key = `${gcj[0].toFixed(1)},${gcj[1].toFixed(1)}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.count += count;
      if (p.city && !existing.cities.includes(p.city)) existing.cities.push(p.city);
      if (!existing.country && p.country) existing.country = p.country;
      if (!existing.code && p.code) existing.code = p.code;
    } else {
      grouped.set(key, {
        wgs: [lon, lat],
        gcj,
        code: String(p.code || ''),
        country: String(p.country || ''),
        cities: p.city ? [String(p.city)] : [],
        count,
      });
    }
  }
  return Array.from(grouped.values());
}

function popupHtml(cluster: Cluster): string {
  const title = [cluster.country || '未知地区', cluster.code ? `(${escapeHtml(cluster.code)})` : ''].filter(Boolean).join(' ');
  const cities = cluster.cities.slice(0, 8).join('、');
  return `<div class="visitor-map-popup">`
    + `<button type="button" class="visitor-map-popup-close" aria-label="关闭">×</button>`
    + `<div class="visitor-map-popup-title">${escapeHtml(title)}</div>`
    + (cities ? `<div class="visitor-map-popup-city">${escapeHtml(cities)}${cluster.cities.length > 8 ? ' 等' : ''}</div>` : '')
    + `<div class="visitor-map-popup-count">访问 ${cluster.count.toLocaleString()} 次</div>`
    + `</div>`;
}

export default function VisitorMap({ period }: { period: string }) {
  const mapRef = useRef<HTMLDivElement>(null);
  const mapboxContainerRef = useRef<HTMLDivElement>(null);
  const amapContainerRef = useRef<HTMLDivElement>(null);
  const activeAdapterRef = useRef<VisitorAdapter | null>(null);
  const renderRef = useRef<() => void>(() => {});
  const clustersRef = useRef<Cluster[]>([]);
  const onlineRef = useRef<any[]>([]);
  const [points, setPoints] = useState<MapPoint[]>([]);
  const [onlineUsers, setOnlineUsers] = useState<any[]>([]);
  const [mapboxToken, setMapboxToken] = useState('');
  const [mapboxApiUrl, setMapboxApiUrl] = useState('https://api.mapbox.com');
  const [apiKey, setApiKey] = useState('');
  const [securityCode, setSecurityCode] = useState('');
  const [provider, setProvider] = useState<'mapbox' | 'amap' | ''>('');
  const [loadFailed, setLoadFailed] = useState(false);
  const clusters = useMemo(() => clusterPoints(points), [points]);

  useEffect(() => {
    optionsApi.list().then((r: any) => {
      const options = r.data || r || {};
      setMapboxToken(String(options.mapbox_access_token || options.footprint_mapbox_token || '').trim());
      setMapboxApiUrl(String(options.mapbox_api_url || '').trim() || 'https://api.mapbox.com');
      setApiKey(String(options.amap_js_api_key || '').trim());
      setSecurityCode(String(options.amap_js_security_code || '').trim());
    }).catch((error) => {
      console.error('读取地图配置失败：', error);
    });
  }, []);

  useEffect(() => {
    api.get(`/analytics/map?period=${period}`).then((r: any) => {
      const payload = r.data || r || {};
      const list = Array.isArray(payload) ? payload : payload.points;
      setPoints(Array.isArray(list) ? list : []);
    }).catch((error) => {
      console.error('读取访客点位失败：', error);
    });
  }, [period]);

  useEffect(() => {
    const fetchOnline = () => api.get('/analytics/online')
      .then((r: any) => setOnlineUsers(Array.isArray(r.data?.online) ? r.data.online : []))
      .catch((error) => {
        console.error('读取在线人数失败：', error);
      });
    fetchOnline();
    const timer = setInterval(fetchOnline, 30000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    clustersRef.current = clusters;
    renderRef.current();
  }, [clusters]);

  useEffect(() => {
    onlineRef.current = onlineUsers;
    renderRef.current();
  }, [onlineUsers]);

  // Mapbox 与高德并行竞速，谁先 ready 用谁；慢的那个由 firstReadyMap 销毁。
  useEffect(() => {
    if (!mapRef.current || (!mapboxToken && !apiKey)) return;
    let disposed = false;
    let ro: ResizeObserver | null = null;
    let raf = 0;
    let timer = 0;
    setProvider('');
    setLoadFailed(false);

    const createMapbox = async () => {
      const module = await import('mapbox-gl');
      if (disposed || !mapboxContainerRef.current) throw new Error('组件已卸载');
      const mapbox = module.default;
      mapbox.accessToken = mapboxToken;
      (mapbox as any).config.API_URL = mapboxApiUrl;

      const map = new mapbox.Map({
        container: mapboxContainerRef.current,
        style: 'mapbox://styles/mapbox/light-v11',
        center: [105, 20],
        zoom: 1.2,
        minZoom: 1,
        maxZoom: 10,
        attributionControl: false,
        logoPosition: 'bottom-left',
        projection: 'mercator',
        renderWorldCopies: true,
        dragPan: true,
        scrollZoom: true,
        touchZoomRotate: true,
      });
      map.addControl(new mapbox.NavigationControl({ showCompass: false }), 'bottom-right');
      map.dragPan.enable();
      map.touchZoomRotate.enable();

      let destroyed = false;
      let markers: any[] = [];
      let popups: any[] = [];
      let readyResolve!: () => void;
      let readyReject!: (error: unknown) => void;
      const ready = new Promise<void>((resolve, reject) => {
        readyResolve = resolve;
        readyReject = reject;
      });
      map.on('error', (event: any) => {
        const status = event?.error?.status;
        const message = String(event?.error?.message || '');
        if (status === 401 || status === 403 || /Unauthorized|Invalid Token|Not Authorized/i.test(message)) {
          readyReject(new Error(`Mapbox 鉴权失败: ${message || status}`));
        }
      });
      map.on('load', () => {
        if (destroyed) return;
        map.resize();
        try {
          if (!map.getSource('country-boundaries')) {
            map.addSource('country-boundaries', { type: 'vector', url: 'mapbox://mapbox.country-boundaries-v1' });
          }
          if (!map.getLayer('country-fills')) {
            map.addLayer({
              id: 'country-fills',
              type: 'fill',
              source: 'country-boundaries',
              'source-layer': 'country_boundaries',
              paint: { 'fill-color': '#22c55e', 'fill-opacity': 0 },
            }, map.getLayer('country-label') ? 'country-label' : undefined as any);
          }
        } catch (error) {
          console.warn('[VisitorMap] optional country layer failed', error);
        }
        readyResolve();
      });

      const render = (currentClusters: Cluster[], online: any[]) => {
        if (destroyed) return;
        for (const marker of markers) marker.remove();
        for (const popup of popups) popup.remove();
        markers = [];
        popups = [];

        const countryMap = new Map<string, number>();
        for (const c of currentClusters) {
          const code = String(c.code || '').toUpperCase();
          if (code) countryMap.set(code, (countryMap.get(code) || 0) + c.count);
        }
        if (map.getLayer('country-fills') && countryMap.size > 0) {
          const maxCount = Math.max(...countryMap.values(), 1);
          const matchExpr: any[] = ['match', ['get', 'iso_3166_1']];
          for (const [code, count] of countryMap) matchExpr.push(code, 0.08 + (count / maxCount) * 0.25);
          matchExpr.push(0);
          map.setPaintProperty('country-fills', 'fill-opacity', matchExpr as any);
        }

        const maxCount = Math.max(...currentClusters.map((c) => c.count), 1);
        for (const cluster of currentClusters) {
          const ratio = Math.log10(cluster.count + 1) / Math.log10(maxCount + 1);
          const size = Math.round(8 + ratio * 16);
          const hue = Math.round(210 - 190 * ratio);
          const el = document.createElement('div');
          el.className = 'visitor-map-bubble';
          el.style.cssText = `width:${size}px;height:${size}px;background:hsla(${hue},85%,52%,0.72);`;
          const popup = new mapbox.Popup({ offset: size / 2 + 4, maxWidth: '300px', className: 'visitor-mapbox-popup' })
            .setHTML(popupHtml(cluster));
          popup.on('open', () => {
            document.querySelector<HTMLButtonElement>('.visitor-map-popup-close')?.addEventListener('click', () => popup.remove());
          });
          const marker = new mapbox.Marker({ element: el })
            .setLngLat(cluster.wgs)
            .setPopup(popup)
            .addTo(map);
          markers.push(marker);
          popups.push(popup);
        }

        const onlineCodes = new Set<string>();
        for (const user of online) {
          const code = String(user?.country_code || '').toUpperCase();
          if (!code || onlineCodes.has(code)) continue;
          const matched = currentClusters.find((c) => String(c.code || '').toUpperCase() === code);
          if (!matched) continue;
          onlineCodes.add(code);
          const el = document.createElement('div');
          el.className = 'visitor-map-online-dot';
          markers.push(new mapbox.Marker({ element: el }).setLngLat(matched.wgs).addTo(map));
        }
      };

      const adapter: VisitorAdapter = {
        render,
        resize: () => { if (!destroyed) map.resize(); },
        destroy: () => {
          if (destroyed) return;
          destroyed = true;
          for (const marker of markers) marker.remove();
          for (const popup of popups) popup.remove();
          markers = [];
          popups = [];
          map.remove();
        },
      };
      return { adapter, ready };
    };

    const createAmap = async () => {
      const AMap = await loadAmap(apiKey, securityCode);
      if (disposed || !amapContainerRef.current) throw new Error('组件已卸载');

      const center = wgs84ToGcj02(105, 20);
      const map = new AMap.Map(amapContainerRef.current, {
        center: [center[0], center[1]],
        zoom: 2,
        minZoom: 2,
        maxZoom: 12,
        viewMode: '2D',
      });
      const infoWindow = new AMap.InfoWindow({
        isCustom: true,
        content: '',
        offset: new AMap.Pixel(0, -16),
        autoMove: true,
      });
      const closePopup = () => infoWindow.close();
      infoWindow.on('close', () => {
        document.querySelector('.visitor-map-popup-close')?.removeEventListener('click', closePopup);
      });

      let destroyed = false;
      let overlays: any[] = [];
      const render = (currentClusters: Cluster[], online: any[]) => {
        if (destroyed) return;
        for (const overlay of overlays) overlay.setMap(null);
        overlays = [];
        infoWindow.close();

        const maxCount = Math.max(...currentClusters.map((c) => c.count), 1);
        for (const cluster of currentClusters) {
          const ratio = Math.log10(cluster.count + 1) / Math.log10(maxCount + 1);
          const size = Math.round(8 + ratio * 16);
          const hue = Math.round(210 - 190 * ratio);
          const marker = new AMap.Marker({
            map,
            position: [cluster.gcj[0], cluster.gcj[1]],
            content: `<div class="visitor-map-bubble" style="width:${size}px;height:${size}px;background:hsla(${hue},85%,52%,0.72)"></div>`,
            offset: new AMap.Pixel(-size / 2, -size / 2),
            title: `${cluster.country || cluster.code || '未知地区'} · ${cluster.count} 次访问`,
            zIndex: 10 + Math.round(ratio * 10),
          });
          marker.on('click', () => {
            infoWindow.setContent(popupHtml(cluster));
            infoWindow.open(map, [cluster.gcj[0], cluster.gcj[1]]);
            document.querySelector<HTMLButtonElement>('.visitor-map-popup-close')?.addEventListener('click', closePopup);
          });
          overlays.push(marker);
        }

        const onlineCodes = new Set<string>();
        for (const user of online) {
          const code = String(user?.country_code || '').toUpperCase();
          if (!code || onlineCodes.has(code)) continue;
          const matched = currentClusters.find((c) => String(c.code || '').toUpperCase() === code);
          if (!matched) continue;
          onlineCodes.add(code);
          overlays.push(new AMap.Marker({
            map,
            position: [matched.gcj[0], matched.gcj[1]],
            content: '<div class="visitor-map-online-dot"></div>',
            offset: new AMap.Pixel(-6, -6),
            title: `${matched.country || code} · 当前在线`,
            zIndex: 120,
          }));
        }
      };

      let readyResolve!: () => void;
      const ready = new Promise<void>((resolve) => { readyResolve = resolve; });
      let readyResolved = false;
      let readyFallback = 0;
      const markReady = () => {
        if (readyResolved || destroyed) return;
        readyResolved = true;
        window.clearTimeout(readyFallback);
        readyResolve();
      };
      map.on('complete', markReady);
      map.on('maploaded', markReady);
      readyFallback = window.setTimeout(markReady, 1200);
      render(clustersRef.current, onlineRef.current);

      const adapter: VisitorAdapter = {
        render,
        resize: () => { if (!destroyed) map.resize(); },
        destroy: () => {
          if (destroyed) return;
          destroyed = true;
          window.clearTimeout(readyFallback);
          for (const overlay of overlays) overlay.setMap(null);
          overlays = [];
          infoWindow.close();
          map.destroy();
        },
      };
      return { adapter, ready };
    };

    const tasks = [];
    if (mapboxToken) tasks.push({ provider: 'mapbox', load: createMapbox });
    if (apiKey) tasks.push({ provider: 'amap', load: createAmap });

    void firstReadyMap<VisitorAdapter>(tasks, {
      timeoutMs: 12000,
      onProviderError: (name, error) => console.warn(`[VisitorMap] ${name} 加载失败`, error),
    }).then(({ provider: winner, adapter }) => {
      if (disposed) {
        adapter.destroy();
        return;
      }
      activeAdapterRef.current = adapter;
      setProvider(winner as 'mapbox' | 'amap');
      renderRef.current = () => activeAdapterRef.current?.render(clustersRef.current, onlineRef.current);
      renderRef.current();
      ro = new ResizeObserver(() => {
        requestAnimationFrame(() => activeAdapterRef.current?.resize());
      });
      ro.observe(mapRef.current!);
      raf = requestAnimationFrame(() => activeAdapterRef.current?.resize());
      timer = window.setTimeout(() => activeAdapterRef.current?.resize(), 200);
    }).catch((error) => {
      if (!disposed) {
        console.warn('[VisitorMap] 全部地图服务加载失败', error);
        setLoadFailed(true);
      }
    });

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      ro?.disconnect();
      renderRef.current = () => {};
      activeAdapterRef.current?.destroy();
      activeAdapterRef.current = null;
    };
  }, [mapboxToken, mapboxApiUrl, apiKey, securityCode]);

  if (!apiKey && !mapboxToken) {
    return (
      <div
        className="border border-border bg-muted text-muted-foreground mb-5 p-6"
        style={{
          height: '480px', display: 'flex', flexDirection: 'column',
          alignItems: 'center', justifyContent: 'center', gap: '10px',
          textAlign: 'center',
        }}
      >
        <Globe size={32} className="text-muted-foreground" />
        <div className="text-foreground text-sm font-medium">访客地图未启用</div>
        <div className="text-xs" style={{ lineHeight: 1.7, maxWidth: '460px' }}>
          在 <code className="bg-card py-px px-1.5" style={{ fontFamily: 'ui-monospace, monospace' }}>系统设置 → 第三方服务</code> 填写 Mapbox Token 或高德地图 Web 端 Key 与安全密钥后即可显示地图（两者并存时自动选用加载最快的一个）。
        </div>
      </div>
    );
  }

  return (
    <div className="analytics-visitor-map border border-border mb-5" style={{ position: 'relative' }}>
      <style>{`
        .analytics-visitor-map .visitor-map-layer { position: absolute; inset: 0; }
        .analytics-visitor-map .visitor-map-provider-badge {
          position: absolute; left: 8px; bottom: 6px; z-index: 3;
          padding: 2px 6px; border-radius: 3px;
          background: rgba(255, 255, 255, 0.82); color: #555;
          font-size: 10px; line-height: 1.4; text-decoration: none;
        }
        .analytics-visitor-map .visitor-map-bubble {
          border-radius: 50%;
          border: 2px solid #fff;
          box-shadow: 0 2px 10px rgba(15, 23, 42, 0.22);
          cursor: pointer;
          transition: transform 0.15s ease;
        }
        .analytics-visitor-map .visitor-map-bubble:hover { transform: scale(1.18); }
        .analytics-visitor-map .visitor-map-online-dot {
          width: 12px; height: 12px; border-radius: 50%;
          background: #22c55e; border: 2px solid #fff;
          box-shadow: 0 0 8px rgba(34, 197, 94, 0.65);
        }
        .analytics-visitor-map .visitor-map-popup {
          position: relative;
          min-width: 180px; max-width: 280px;
          padding: 12px 30px 12px 14px;
          border-radius: 6px;
          border: 1px solid var(--border);
          background: var(--card);
          color: var(--card-foreground);
          box-shadow: 0 12px 28px rgba(15, 23, 42, 0.18);
          font-size: 12px; line-height: 1.6;
        }
        .analytics-visitor-map .visitor-map-popup-title { font-weight: 600; font-size: 13px; }
        .analytics-visitor-map .visitor-map-popup-city { color: var(--muted-foreground); margin-top: 2px; }
        .analytics-visitor-map .visitor-map-popup-count { margin-top: 6px; font-weight: 600; }
        .analytics-visitor-map .visitor-map-popup-close {
          position: absolute; top: 6px; right: 8px;
          border: 0; background: transparent; cursor: pointer;
          color: var(--muted-foreground); font-size: 18px; line-height: 1;
        }
        .analytics-visitor-map .visitor-mapbox-popup .mapboxgl-popup-content { padding: 0; background: transparent; box-shadow: none; }
        .analytics-visitor-map .visitor-mapbox-popup .mapboxgl-popup-close-button { display: none; }
      `}</style>
      <div ref={mapRef} data-map-provider={provider} style={{ width: '100%', height: '480px', position: 'relative', touchAction: 'none' }}>
        <div ref={mapboxContainerRef} className="visitor-map-layer" style={{ visibility: provider && provider !== 'mapbox' ? 'hidden' : undefined }} />
        <div ref={amapContainerRef} className="visitor-map-layer" style={{ visibility: provider && provider !== 'amap' ? 'hidden' : undefined }} />
        {provider === 'mapbox' && (
          <a className="visitor-map-provider-badge" href="https://www.mapbox.com/about/maps" target="_blank" rel="noopener">
            © Mapbox © OpenStreetMap
          </a>
        )}
        {loadFailed && (
          <div style={{
            position: 'absolute', inset: 0, height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center',
            color: 'var(--muted-foreground)', fontSize: '12px', textAlign: 'center', padding: '0 24px',
          }}>
            地图加载失败，请检查 Mapbox Token / 高德 Key 与域名白名单配置
          </div>
        )}
      </div>
    </div>
  );
}
