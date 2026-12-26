'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
// 地图样式跟着这个组件走，不放 globals.css —— 那样全站每个页面都要为
// 地图库付阻塞渲染的代价。
import 'mapbox-gl/dist/mapbox-gl.css';
import { useThemeContext } from '@/lib/theme-context';
import { firstReadyMap, type MapAdapter } from '@/lib/map-race';
import { wgs84ToGcj02 } from '@/lib/map-coords';

type FootprintPoint = {
  id: number;
  href?: string;
  title: string;
  city_name?: string;
  country_name?: string;
  country_code?: string;
  location?: string;
  flag?: string;
  date?: string;
  latitude?: number | null;
  longitude?: number | null;
  visited_at?: number;
};

const COUNTRY_SOURCE_ID = 'footprint-country-boundaries';
const COUNTRY_FILL_LAYER_ID = 'footprint-country-fill';
const COUNTRY_LINE_LAYER_ID = 'footprint-country-line';

type FootprintAdapter = MapAdapter & {
  setActivePoint: (id: number | null) => void;
};

type AmapGlobal = {
  Map: new (container: HTMLElement, options: Record<string, unknown>) => any;
  Marker: new (options: Record<string, unknown>) => any;
  InfoWindow: new (options: Record<string, unknown>) => any;
  Pixel: new (x: number, y: number) => any;
  LngLat?: new (lng: number, lat: number) => any;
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

function loadAmapLoader(): Promise<void> {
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

function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function popupHtml(markerPoints: FootprintPoint[]): string {
  const cards = markerPoints
    .slice()
    .sort((a, b) => Number(b.visited_at || 0) - Number(a.visited_at || 0))
    .map((item) => {
      const location = [
        item.flag ? `<img src="${escapeHtml(item.flag)}" alt="" loading="lazy">` : '',
        `<span>${escapeHtml(item.country_name || item.city_name || item.location || '未命名地点')}</span>`,
      ].join('');
      const date = item.date ? `<time datetime="${escapeHtml(item.date)}">${escapeHtml(item.date)}</time>` : '';
      const inner = `<strong class="footprint-map-popup-title">${escapeHtml(item.title || '未命名文章')}</strong>`
        + `<div class="footprint-map-popup-meta"><span class="footprint-map-popup-location">${location}</span>${date}</div>`;
      const tag = item.href ? 'a' : 'div';
      const href = item.href ? ` href="${escapeHtml(item.href)}" target="_blank" rel="noopener"` : '';
      return `<${tag} class="footprint-map-popup-card"${href}>${inner}</${tag}>`;
    })
    .join('');
  return `<div class="footprint-map-popup"><button type="button" class="footprint-amap-popup-close" aria-label="关闭">×</button>${cards}</div>`;
}

export default function FootprintMap({
  points,
  token,
  apiUrl,
  apiKey,
  securityCode,
  center,
  zoom,
  activePointId = null,
  onActiveMarkerChange,
}: {
  points: FootprintPoint[];
  token?: string;
  apiUrl?: string;
  apiKey?: string;
  securityCode?: string;
  center: [number, number];
  zoom: number;
  activePointId?: number | null;
  onActiveMarkerChange?: (point: { x: number; y: number } | null) => void;
}) {
  const mapRef = useRef<HTMLDivElement>(null);
  const mapboxContainerRef = useRef<HTMLDivElement>(null);
  const amapContainerRef = useRef<HTMLDivElement>(null);
  const winnerRef = useRef<FootprintAdapter | null>(null);
  const activePointIdRef = useRef<number | null>(activePointId);
  const onActiveMarkerChangeRef = useRef(onActiveMarkerChange);
  activePointIdRef.current = activePointId;
  onActiveMarkerChangeRef.current = onActiveMarkerChange;
  const [provider, setProvider] = useState<'mapbox' | 'amap' | ''>('');
  const [loadFailed, setLoadFailed] = useState(false);
  const { theme } = useThemeContext();

  // Nebula 是暗色主题，Mapbox 默认 light-v11 底图在暗色页面里撞色刺眼。
  const isDark = theme?.name === 'Nebula';
  const mapStyle = isDark ? 'mapbox://styles/mapbox/dark-v11' : 'mapbox://styles/mapbox/light-v11';
  const fillColor = isDark ? '#80cfff' : '#4f9cff';
  const fillOpacity = isDark ? 0.22 : 0.18;
  const lineColor = isDark ? '#80cfff' : '#0052d9';
  const lineOpacity = isDark ? 0.55 : 0.38;

  const coords = useMemo(() => {
    const unique = new Map<string, { point: FootprintPoint; points: FootprintPoint[]; wgs: [number, number]; gcj: [number, number] }>();
    (points || [])
      .filter((p) => typeof p.latitude === 'number' && typeof p.longitude === 'number')
      .forEach((p) => {
        const wgs: [number, number] = [p.longitude as number, p.latitude as number];
        const gcj = wgs84ToGcj02(wgs[0], wgs[1]);
        // Mapbox 用 WGS-84；高德必须 GCJ-02，两者按各自坐标系聚合
        const key = wgs.map((v) => v.toFixed(6)).join(',');
        const existing = unique.get(key);
        if (existing) {
          existing.points.push(p);
        } else {
          unique.set(key, { point: p, points: [p], wgs, gcj });
        }
      });
    return Array.from(unique.values());
  }, [points]);

  const coordsKey = coords
    .map((item) => `${item.points.map((point) => [point.id, point.title, point.date, point.href].join(':')).join(',')}:${item.wgs.join(',')}`)
    .join('|');
  const centerKey = `${center[0]},${center[1]}`;
  const countryCodes = useMemo(() => (
    Array.from(new Set(
      (points || [])
        .map((point) => String(point.country_code || '').trim().toUpperCase())
        .filter((code) => /^[A-Z]{2}$/.test(code)),
    )).sort()
  ), [points]);
  const countryCodesKey = countryCodes.join(',');
  const mapboxToken = (token || '').trim();
  const mapboxApiUrl = (apiUrl || '').trim().replace(/\/+$/, '') || 'https://api.mapbox.com';
  const key = (apiKey || '').trim();
  const code = (securityCode || '').trim();

  useEffect(() => {
    if (!mapRef.current || (!mapboxToken && !key)) return;
    let disposed = false;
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
        style: mapStyle,
        center,
        zoom,
        minZoom: 1,
        maxZoom: 12,
        attributionControl: false,
        renderWorldCopies: false,
      });
      map.addControl(new mapbox.NavigationControl({ showCompass: false }), 'bottom-right');
      let destroyed = false;
      const bounds = new mapbox.LngLatBounds();
      const markers: Array<{ el: HTMLDivElement; wgs: [number, number]; pointIds: number[] }> = [];
      let activeGroup: (typeof markers)[number] | null = null;

      const syncActive = () => {
        if (destroyed) return;
        const id = activePointIdRef.current;
        activeGroup = id == null
          ? null
          : markers.find((item) => item.pointIds.includes(id)) || null;
        markers.forEach((item) => item.el.classList.toggle('is-active', item === activeGroup));
        if (!activeGroup) {
          onActiveMarkerChangeRef.current?.(null);
          return;
        }
        const pixel = map.project(activeGroup.wgs);
        onActiveMarkerChangeRef.current?.({ x: Number(pixel.x), y: Number(pixel.y) });
      };
      map.on('move', syncActive);
      map.on('zoom', syncActive);
      map.on('resize', syncActive);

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
        if (countryCodes.length > 0) {
          const labelLayer = map.getStyle().layers?.find((layer: any) => layer.type === 'symbol' && (layer.layout as any)?.['text-field']);
          const countryFilter: any = [
            'all',
            ['match', ['get', 'iso_3166_1'], countryCodes, true, false],
            ['==', ['get', 'disputed'], 'false'],
          ];
          if (!map.getSource(COUNTRY_SOURCE_ID)) {
            map.addSource(COUNTRY_SOURCE_ID, { type: 'vector', url: 'mapbox://mapbox.country-boundaries-v1' });
          }
          map.addLayer({
            id: COUNTRY_FILL_LAYER_ID,
            type: 'fill',
            source: COUNTRY_SOURCE_ID,
            'source-layer': 'country_boundaries',
            filter: countryFilter,
            paint: { 'fill-color': fillColor, 'fill-opacity': fillOpacity },
          } as any, labelLayer?.id);
          map.addLayer({
            id: COUNTRY_LINE_LAYER_ID,
            type: 'line',
            source: COUNTRY_SOURCE_ID,
            'source-layer': 'country_boundaries',
            filter: countryFilter,
            paint: { 'line-color': lineColor, 'line-opacity': lineOpacity, 'line-width': 1.2 },
          } as any, labelLayer?.id);
        }

        for (const { point, points: markerPoints, wgs } of coords) {
          const el = document.createElement('div');
          el.className = 'footprint-map-marker';
          el.setAttribute('aria-label', [point.city_name, point.country_name].filter(Boolean).join(' · ') || point.title || '足迹');

          const popup = document.createElement('div');
          popup.className = 'footprint-map-popup';
          markerPoints
            .slice()
            .sort((a, b) => Number(b.visited_at || 0) - Number(a.visited_at || 0))
            .forEach((item) => {
              const card = item.href ? document.createElement('a') : document.createElement('div');
              card.className = 'footprint-map-popup-card';
              if (item.href) card.setAttribute('href', item.href);

              const title = document.createElement('strong');
              title.className = 'footprint-map-popup-title';
              title.textContent = item.title || '未命名文章';

              const meta = document.createElement('div');
              meta.className = 'footprint-map-popup-meta';

              const location = document.createElement('span');
              location.className = 'footprint-map-popup-location';
              if (item.flag) {
                const flag = document.createElement('img');
                flag.src = item.flag;
                flag.alt = '';
                flag.loading = 'lazy';
                location.appendChild(flag);
              }
              const country = document.createElement('span');
              country.textContent = item.country_name || item.city_name || item.location || '未命名地点';
              location.appendChild(country);

              const date = document.createElement('time');
              date.textContent = item.date || '';
              if (item.date) date.setAttribute('datetime', item.date);

              meta.appendChild(location);
              meta.appendChild(date);
              card.appendChild(title);
              card.appendChild(meta);
              popup.appendChild(card);
            });

          new mapbox.Marker({ element: el, anchor: 'center' })
            .setLngLat(wgs)
            .setPopup(new mapbox.Popup({ offset: 16, maxWidth: '360px', className: 'footprint-mapbox-popup' }).setDOMContent(popup))
            .addTo(map);
          markers.push({ el, wgs, pointIds: markerPoints.map((p) => Number(p.id)) });
          bounds.extend(wgs);
        }

        if (coords.length === 1) {
          map.flyTo({ center: coords[0].wgs, zoom: Math.max(zoom, 4), duration: 0 });
        } else if (coords.length > 1) {
          map.fitBounds(bounds, { padding: 56, maxZoom: 6, duration: 0 });
        }
        syncActive();
        readyResolve();
      });

      const adapter: FootprintAdapter = {
        setActivePoint: syncActive,
        destroy: () => {
          if (destroyed) return;
          destroyed = true;
          onActiveMarkerChangeRef.current?.(null);
          map.remove();
        },
      };
      return { adapter, ready };
    };

    const createAmap = async () => {
      await loadAmapLoader();
      if (disposed || !amapContainerRef.current || !window.AMapLoader) throw new Error('组件已卸载');
      window._AMapSecurityConfig = code ? { securityJsCode: code } : {};
      const AMap = await window.AMapLoader.load({ key, version: '2.0' });
      if (disposed || !amapContainerRef.current) throw new Error('组件已卸载');

      const gcjCenter = wgs84ToGcj02(center[0], center[1]);
      const map = new AMap.Map(amapContainerRef.current, {
        center: [gcjCenter[0], gcjCenter[1]],
        zoom,
        minZoom: 3,
        maxZoom: 18,
        viewMode: '2D',
      });
      const infoWindow = new AMap.InfoWindow({
        isCustom: true,
        content: '',
        offset: new AMap.Pixel(0, -18),
        autoMove: true,
      });
      const closePopup = () => infoWindow.close();
      infoWindow.on('close', () => {
        document.querySelector('.footprint-amap-popup-close')?.removeEventListener('click', closePopup);
      });

      let destroyed = false;
      const markerGroups = coords.map((item) => {
        const marker = new AMap.Marker({
          map,
          position: [item.gcj[0], item.gcj[1]],
          content: '<div class="footprint-map-marker" aria-hidden="true"></div>',
          offset: new AMap.Pixel(-8, -8),
          title: [item.point.city_name, item.point.country_name].filter(Boolean).join(' · ') || item.point.title || '足迹',
        });
        marker.on('click', () => {
          infoWindow.setContent(popupHtml(item.points));
          infoWindow.open(map, [item.gcj[0], item.gcj[1]]);
          const btn = document.querySelector<HTMLButtonElement>('.footprint-amap-popup-close');
          btn?.addEventListener('click', closePopup);
        });
        return { gcj: item.gcj, points: item.points, marker };
      });

      const syncActive = () => {
        if (destroyed) return;
        const activeId = activePointIdRef.current;
        const activeGroup = activeId == null
          ? null
          : markerGroups.find((group) => group.points.some((point) => Number(point.id) === Number(activeId))) || null;
        markerGroups.forEach((group) => {
          group.marker.setContent(
            `<div class="footprint-map-marker${group === activeGroup ? ' is-active' : ''}" aria-hidden="true"></div>`,
          );
        });
        if (!activeGroup) {
          onActiveMarkerChangeRef.current?.(null);
          return;
        }
        const lngLat = typeof AMap.LngLat === 'function'
          ? new (AMap.LngLat as any)(activeGroup.gcj[0], activeGroup.gcj[1])
          : activeGroup.gcj;
        const pixel = map.lngLatToContainer?.(lngLat);
        onActiveMarkerChangeRef.current?.(pixel ? { x: Number(pixel.x), y: Number(pixel.y) } : null);
      };
      map.on('complete', syncActive);
      map.on('move', syncActive);
      map.on('zoom', syncActive);
      map.on('resize', syncActive);
      window.addEventListener('resize', syncActive);
      syncActive();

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
      // AMap 的 complete 在 DOM 渲染兜底或某些网络条件下可能不触发；
      // maploaded / complete 任一到达即算就绪，并有 1.2s 兜底，避免竞速时被误判超时。
      map.on('complete', markReady);
      map.on('maploaded', markReady);
      readyFallback = window.setTimeout(markReady, 1200);

      const markers = markerGroups.map((group) => group.marker);
      if (markers.length === 1) {
        map.setZoomAndCenter(Math.max(zoom, 4), coords[0].gcj);
      } else if (markers.length > 1) {
        map.setFitView(markers, false, [56, 56, 56, 56]);
      }

      const adapter: FootprintAdapter = {
        setActivePoint: syncActive,
        destroy: () => {
          if (destroyed) return;
          destroyed = true;
          window.clearTimeout(readyFallback);
          window.removeEventListener('resize', syncActive);
          onActiveMarkerChangeRef.current?.(null);
          map.destroy();
        },
      };
      return { adapter, ready };
    };

    const tasks = [];
    if (mapboxToken) tasks.push({ provider: 'mapbox', load: createMapbox });
    if (key) tasks.push({ provider: 'amap', load: createAmap });

    void firstReadyMap<FootprintAdapter>(tasks, {
      timeoutMs: 12000,
      onProviderError: (name, error) => console.warn(`[FootprintMap] ${name} 加载失败`, error),
    }).then(({ provider: winner, adapter }) => {
      if (disposed) {
        adapter.destroy();
        return;
      }
      winnerRef.current = adapter;
      setProvider(winner as 'mapbox' | 'amap');
      adapter.setActivePoint(activePointIdRef.current);
    }).catch((error) => {
      if (!disposed) {
        console.warn('[FootprintMap] 全部地图服务加载失败', error);
        setLoadFailed(true);
      }
    });

    return () => {
      disposed = true;
      winnerRef.current?.destroy();
      winnerRef.current = null;
      onActiveMarkerChangeRef.current?.(null);
    };
  }, [mapboxToken, mapboxApiUrl, key, code, centerKey, zoom, coordsKey, countryCodesKey, mapStyle, fillColor, fillOpacity, lineColor, lineOpacity]);

  useEffect(() => {
    winnerRef.current?.setActivePoint(activePointId);
  }, [activePointId]);

  if (!mapboxToken && !key) {
    return (
      <div className="footprint-map-placeholder">
        <i className="fa-regular fa-map-location-dot" aria-hidden="true" />
        <span>请在后台「设置 → 第三方服务」填写 Mapbox Token 或高德地图 Web 端 Key</span>
      </div>
    );
  }

  return (
    <div ref={mapRef} className="footprint-map" data-map-provider={provider}>
      <div ref={mapboxContainerRef} className="footprint-map-layer" style={{ visibility: provider && provider !== 'mapbox' ? 'hidden' : undefined }} />
      <div ref={amapContainerRef} className="footprint-map-layer" style={{ visibility: provider && provider !== 'amap' ? 'hidden' : undefined }} />
      {provider === 'mapbox' && (
        <a
          className="footprint-map-provider-badge"
          href="https://www.mapbox.com/about/maps"
          target="_blank"
          rel="noopener"
        >
          © Mapbox © OpenStreetMap
        </a>
      )}
      {loadFailed && (
        <div className="footprint-map-placeholder">
          <i className="fa-regular fa-map-location-dot" aria-hidden="true" />
          <span>地图加载失败，请检查 Mapbox Token / 高德 Key 与域名白名单配置</span>
        </div>
      )}
    </div>
  );
}
