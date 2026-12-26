'use client';

import { useEffect, useRef, useState } from 'react';
import { Globe } from 'lucide-react';
import api, { optionsApi } from '@/lib/api';
import { loadAmap, wgs84ToGcj02 } from '@/lib/amap';

interface MapPoint {
  lat: number;
  lon: number;
  country: string;
  city: string;
  code: string;
  count: number;
}

interface Cluster {
  gcj: [number, number];
  code: string;
  country: string;
  cities: string[];
  count: number;
}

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
    // 约 11 km 网格聚合，避免同一城市多个坐标点互相覆盖
    const key = `${gcj[0].toFixed(1)},${gcj[1].toFixed(1)}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.count += count;
      if (p.city && !existing.cities.includes(p.city)) existing.cities.push(p.city);
      if (!existing.country && p.country) existing.country = p.country;
      if (!existing.code && p.code) existing.code = p.code;
    } else {
      grouped.set(key, {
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
  const mapObjRef = useRef<any>(null);
  const overlaysRef = useRef<any[]>([]);
  const infoWindowRef = useRef<any>(null);
  const renderRef = useRef<() => void>(() => {});
  const pointsRef = useRef<Cluster[]>([]);
  const onlineRef = useRef<any[]>([]);
  const [points, setPoints] = useState<MapPoint[]>([]);
  const [onlineUsers, setOnlineUsers] = useState<any[]>([]);
  const [apiKey, setApiKey] = useState('');
  const [securityCode, setSecurityCode] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    optionsApi.list().then((r: any) => {
      const options = r.data || r || {};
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
    pointsRef.current = clusterPoints(points);
    renderRef.current();
  }, [points]);

  useEffect(() => {
    onlineRef.current = onlineUsers;
    renderRef.current();
  }, [onlineUsers]);

  // 初始化高德地图（与前台足迹页共用同一组 Key / 安全密钥）
  useEffect(() => {
    if (!apiKey || !mapRef.current) return;
    let disposed = false;
    let ro: ResizeObserver | null = null;
    let raf = 0;
    let timer = 0;
    setLoadFailed(false);

    const initialize = async () => {
      const AMap = await loadAmap(apiKey, securityCode);
      if (disposed || !mapRef.current) return;

      mapObjRef.current?.destroy();
      mapObjRef.current = null;
      const center = wgs84ToGcj02(105, 20);
      const map = new AMap.Map(mapRef.current, {
        center: [center[0], center[1]],
        zoom: 2,
        minZoom: 2,
        maxZoom: 12,
        viewMode: '2D',
      });
      mapObjRef.current = map;

      const infoWindow = new AMap.InfoWindow({
        isCustom: true,
        content: '',
        offset: new AMap.Pixel(0, -16),
        autoMove: true,
      });
      infoWindowRef.current = infoWindow;
      const closePopup = () => infoWindow.close();
      infoWindow.on('close', () => {
        document.querySelector('.visitor-map-popup-close')?.removeEventListener('click', closePopup);
      });

      renderRef.current = () => {
        if (disposed || !mapObjRef.current) return;
        for (const overlay of overlaysRef.current) overlay.setMap(null);
        overlaysRef.current = [];
        infoWindow.close();

        const clusters = pointsRef.current;
        const maxCount = Math.max(...clusters.map((c) => c.count), 1);

        for (const cluster of clusters) {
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
          overlaysRef.current.push(marker);
        }

        // 在线用户绿点：按国家去重，叠加在对应访客点位上
        const onlineCodes = new Set<string>();
        for (const user of onlineRef.current) {
          const code = String(user?.country_code || '').toUpperCase();
          if (!code || onlineCodes.has(code)) continue;
          const matched = clusters.find((c) => c.code.toUpperCase() === code);
          if (!matched) continue;
          onlineCodes.add(code);
          const dot = new AMap.Marker({
            map,
            position: [matched.gcj[0], matched.gcj[1]],
            content: '<div class="visitor-map-online-dot"></div>',
            offset: new AMap.Pixel(-6, -6),
            title: `${matched.country || code} · 当前在线`,
            zIndex: 120,
          });
          overlaysRef.current.push(dot);
        }
      };
      renderRef.current();

      // SPA 切页时容器宽高可能还没稳定，监听尺寸变化主动 resize
      if (typeof ResizeObserver !== 'undefined' && mapRef.current) {
        ro = new ResizeObserver(() => {
          requestAnimationFrame(() => mapObjRef.current?.resize());
        });
        ro.observe(mapRef.current);
      }
      raf = requestAnimationFrame(() => mapObjRef.current?.resize());
      timer = window.setTimeout(() => mapObjRef.current?.resize(), 200);
    };

    void initialize().catch((error) => {
      console.warn('[VisitorMap] 高德地图加载失败', error);
      if (!disposed) setLoadFailed(true);
    });

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      ro?.disconnect();
      renderRef.current = () => {};
      infoWindowRef.current?.close();
      infoWindowRef.current = null;
      overlaysRef.current = [];
      mapObjRef.current?.destroy();
      mapObjRef.current = null;
    };
  }, [apiKey, securityCode]);

  if (!apiKey) {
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
          在 <code className="bg-card py-px px-1.5" style={{ fontFamily: 'ui-monospace, monospace' }}>系统设置 → 第三方服务 → 高德地图 JS API</code> 填写 Web 端 Key 与安全密钥后即可显示地图（与前台足迹页共用）。申请地址：
          <a href="https://lbs.amap.com" target="_blank" rel="noreferrer" className="text-primary ml-1">lbs.amap.com</a>
        </div>
      </div>
    );
  }

  return (
    <div className="analytics-visitor-map border border-border mb-5" style={{ position: 'relative' }}>
      <style>{`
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
      `}</style>
      <div ref={mapRef} style={{ width: '100%', height: '480px', touchAction: 'none' }}>
        {loadFailed && (
          <div style={{
            height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center',
            color: 'var(--muted-foreground)', fontSize: '12px', textAlign: 'center', padding: '0 24px',
          }}>
            高德地图加载失败，请检查 Web 端 Key、安全密钥与域名白名单配置
          </div>
        )}
      </div>
    </div>
  );
}
