'use client';

import { useCallback, useEffect, useMemo, useRef } from 'react';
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
  apiKey,
  securityCode,
  center,
  zoom,
  activePointId = null,
  onActiveMarkerChange,
}: {
  points: FootprintPoint[];
  apiKey?: string;
  securityCode?: string;
  center: [number, number];
  zoom: number;
  activePointId?: number | null;
  onActiveMarkerChange?: (point: { x: number; y: number } | null) => void;
}) {
  const mapRef = useRef<HTMLDivElement>(null);
  const mapObjRef = useRef<any>(null);
  const amapRef = useRef<AmapGlobal | null>(null);
  const markerGroupsRef = useRef<Array<{ gcj: [number, number]; points: FootprintPoint[]; marker: any }>>([]);
  const activePointIdRef = useRef<number | null>(activePointId);
  const onActiveMarkerChangeRef = useRef(onActiveMarkerChange);
  activePointIdRef.current = activePointId;
  onActiveMarkerChangeRef.current = onActiveMarkerChange;

  /** 高亮当前悬停足迹对应的地图定位点，并把它的容器像素坐标回报给外层画箭头。 */
  const syncActiveMarker = useCallback(() => {
    const AMap = amapRef.current;
    const map = mapObjRef.current;
    if (!AMap || !map) return;
    const activeId = activePointIdRef.current;
    const groups = markerGroupsRef.current;
    const activeGroup = activeId == null
      ? null
      : groups.find((group) => group.points.some((point) => Number(point.id) === Number(activeId))) || null;

    groups.forEach((group) => {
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
  }, []);

  const coords = useMemo(() => {
    const unique = new Map<string, { point: FootprintPoint; points: FootprintPoint[]; gcj: [number, number] }>();
    (points || [])
      .filter((p) => typeof p.latitude === 'number' && typeof p.longitude === 'number')
      .forEach((p) => {
        const gcj = wgs84ToGcj02(p.longitude as number, p.latitude as number);
        const key = gcj.map((v) => v.toFixed(6)).join(',');
        const existing = unique.get(key);
        if (existing) {
          existing.points.push(p);
        } else {
          unique.set(key, { point: p, points: [p], gcj });
        }
      });
    return Array.from(unique.values());
  }, [points]);

  const coordsKey = coords
    .map((item) => `${item.points.map((point) => [point.id, point.title, point.date, point.href].join(':')).join(',')}:${item.gcj.join(',')}`)
    .join('|');
  const centerKey = `${center[0]},${center[1]}`;
  const key = (apiKey || '').trim();
  const code = (securityCode || '').trim();

  useEffect(() => {
    if (!key || !mapRef.current) return;
    let disposed = false;

    const initializeMap = async () => {
      await loadAmapLoader();
      if (disposed || !mapRef.current || !window.AMapLoader) return;

      // 2021-12-02 之后申请的高德 Key 需要配合安全密钥使用；
      // 必须在 AMapLoader.load 之前设置，否则鉴权失败、底图空白。
      window._AMapSecurityConfig = code ? { securityJsCode: code } : {};
      const AMap = await window.AMapLoader.load({ key, version: '2.0' });
      if (disposed || !mapRef.current) return;
      amapRef.current = AMap;

      if (mapObjRef.current) {
        mapObjRef.current.destroy();
        mapObjRef.current = null;
      }

      const gcjCenter = wgs84ToGcj02(center[0], center[1]);
      const map = new AMap.Map(mapRef.current, {
        center: [gcjCenter[0], gcjCenter[1]],
        zoom,
        minZoom: 3,
        maxZoom: 18,
        viewMode: '2D',
      });
      mapObjRef.current = map;

      const infoWindow = new AMap.InfoWindow({
        isCustom: true,
        content: '',
        offset: new AMap.Pixel(0, -18),
        autoMove: true,
      });
      infoWindow.on('close', () => {
        const btn = document.querySelector('.footprint-amap-popup-close');
        btn?.removeEventListener('click', closePopup);
      });
      function closePopup() {
        infoWindow.close();
      }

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
      markerGroupsRef.current = markerGroups;
      map.on('complete', syncActiveMarker);
      map.on('move', syncActiveMarker);
      map.on('zoom', syncActiveMarker);
      map.on('resize', syncActiveMarker);
      window.addEventListener('resize', syncActiveMarker);
      syncActiveMarker();

      const markers = markerGroups.map((group) => group.marker);

      if (markers.length === 1) {
        map.setZoomAndCenter(Math.max(zoom, 4), coords[0].gcj);
      } else if (markers.length > 1) {
        map.setFitView(markers, false, [56, 56, 56, 56]);
      }
    };

    void initializeMap().catch(() => {
      if (disposed || !mapRef.current) return;
      mapRef.current.innerHTML = '<div class="footprint-map-placeholder">高德地图加载失败，请检查 Key 与域名白名单配置</div>';
    });

    return () => {
      disposed = true;
      window.removeEventListener('resize', syncActiveMarker);
      markerGroupsRef.current = [];
      amapRef.current = null;
      onActiveMarkerChangeRef.current?.(null);
      mapObjRef.current?.destroy();
      mapObjRef.current = null;
    };
  }, [key, code, centerKey, zoom, coordsKey, syncActiveMarker]);

  useEffect(() => {
    syncActiveMarker();
  }, [activePointId, syncActiveMarker]);

  if (!key) {
    return (
      <div className="footprint-map-placeholder">
        <i className="fa-regular fa-map-location-dot" aria-hidden="true" />
        <span>请在后台「设置 → 第三方服务 → 高德地图 JS API」填写 Web 端 Key（请到高德开放平台自行申请 key 并替换此占位符）</span>
      </div>
    );
  }

  return <div ref={mapRef} className="footprint-map" />;
}
