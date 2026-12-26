'use client';

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import PageTitle from '@/components/blog/PageTitle';
import FootprintMap from '@/components/blog/FootprintMap';
import FootprintTimeline, { type FootprintTimelineItem } from '@/components/blog/FootprintTimeline';
import { randomCoverUrl } from '@/lib/blog-image';
import { buildPermalink } from '@/lib/permalink';
import { datePartsInTimeZone, resolveSiteTimeZone } from '@/lib/timezone';

const API_BASE = '/api/v1';

type FootprintRow = {
  id: number;
  post_id?: number;
  display_id?: number;
  title: string;
  slug?: string;
  cover_url?: string;
  created_at?: number;
  visited_at?: number;
  country_name?: string;
  country_code?: string;
  city_name?: string;
  latitude?: number | null;
  longitude?: number | null;
  [key: string]: any;
};

function parseCenter(value?: string): [number, number] {
  const [lng, lat] = (value || '').split(',').map((v) => Number(v.trim()));
  if (Number.isFinite(lng) && Number.isFinite(lat)) return [lng, lat];
  return [108.14, 33.87];
}

function formatDate(seconds: number | undefined, timeZone: string) {
  if (!seconds) return '';
  const { year, month, day } = datePartsInTimeZone(seconds * 1000, timeZone);
  if (!year) return '';
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function footprintTime(item: FootprintRow) {
  return Number(item.visited_at || item.created_at || 0);
}

function buildTimelineItems(rows: FootprintRow[], options: Record<string, string>, timeZone: string): FootprintTimelineItem[] {
  const chronologicalOrder = new Map<number, number>();
  [...rows]
    .sort((a, b) => {
      const at = footprintTime(a);
      const bt = footprintTime(b);
      if (at !== bt) return at - bt;
      return Number(a.id || 0) - Number(b.id || 0);
    })
    .forEach((item, index) => {
      chronologicalOrder.set(Number(item.id), index + 1);
    });

  return rows.map((item) => {
    const href = buildPermalink({
      id: item.post_id,
      display_id: item.display_id,
      slug: item.slug,
      created_at: item.created_at,
    }, options.permalink_structure);
    const countryCode = String(item.country_code || '').trim().toLowerCase();
    const countryName = String(item.country_name || '').trim().toLowerCase();
    const cityName = String(item.city_name || '').trim().toLowerCase();
    const location = [item.city_name, item.country_name].filter(Boolean).join(' · ');
    const placeKey = [
      countryCode,
      countryName,
      cityName,
    ].filter(Boolean).join('|');

    return {
      id: item.id,
      href,
      title: item.title || '未命名文章',
      cover: item.cover_url || randomCoverUrl(item.post_id ?? item.id, options),
      location,
      flag: countryCode ? `https://flagcdn.io/flags/4x3/${countryCode}.svg` : '',
      date: formatDate(item.visited_at, timeZone),
      placeKey,
      countryKey: countryCode || countryName,
      cityKey: cityName ? [countryCode || countryName, cityName].filter(Boolean).join('|') : '',
      order: chronologicalOrder.get(Number(item.id)) || 0,
    };
  });
}

export default function FootprintsClient({
  initialRows,
  options,
}: {
  initialRows: FootprintRow[];
  options: Record<string, string>;
}) {
  const [keyword, setKeyword] = useState('');
  const [rows, setRows] = useState<FootprintRow[]>(initialRows);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [activeFootprintId, setActiveFootprintId] = useState<number | null>(null);
  const [markerPoint, setMarkerPoint] = useState<{ x: number; y: number } | null>(null);
  const [locatePath, setLocatePath] = useState<{ path: string; x2: number; y2: number } | null>(null);
  const locateWrapRef = useRef<HTMLDivElement | null>(null);
  const mapSlotRef = useRef<HTMLDivElement | null>(null);
  const timelineSlotRef = useRef<HTMLDivElement | null>(null);
  const enabled = options.footprint_enabled === 'true' || (options.footprint_enabled as any) === true;
  const mapboxToken = (options.mapbox_access_token || options.footprint_mapbox_token || '').trim();
  const mapboxApiUrl = (options.mapbox_api_url || '').trim();
  const amapJsKey = (options.amap_js_api_key || '').trim();
  const amapSecurityCode = (options.amap_js_security_code || '').trim();
  const center = parseCenter(options.footprint_default_center);
  const zoom = Number(options.footprint_default_zoom || 3);
  const timeZone = resolveSiteTimeZone(options);
  const timelineItems = useMemo(() => buildTimelineItems(rows, options, timeZone), [rows, options, timeZone]);
  const mapPoints = useMemo(() => rows.map((item) => {
    const countryCode = String(item.country_code || '').trim().toLowerCase();
    const href = buildPermalink({
      id: item.post_id,
      display_id: item.display_id,
      slug: item.slug,
      created_at: item.created_at,
    }, options.permalink_structure);

    return {
      ...item,
      href,
      location: [item.city_name, item.country_name].filter(Boolean).join(' · '),
      flag: countryCode ? `https://flagcdn.io/flags/4x3/${countryCode}.svg` : '',
      date: formatDate(item.visited_at, timeZone),
    };
  }), [rows, options, timeZone]);

  /** 从悬停卡片的「定位」标签画箭头，指向上方地图里该足迹对应的定位点。 */
  const updateLocatePath = useCallback(() => {
    const wrap = locateWrapRef.current;
    const mapSlot = mapSlotRef.current;
    const timelineSlot = timelineSlotRef.current;
    const id = activeFootprintId;
    if (!wrap || !mapSlot || !timelineSlot || id == null || !markerPoint) {
      setLocatePath(null);
      return;
    }
    const locationEl = timelineSlot.querySelector<HTMLElement>(
      `[data-footprint-id="${id}"] .footprint-card-location`,
    );
    if (!locationEl) {
      setLocatePath(null);
      return;
    }
    const wrapRect = wrap.getBoundingClientRect();
    const mapRect = mapSlot.getBoundingClientRect();
    const locRect = locationEl.getBoundingClientRect();
    const x1 = locRect.left - wrapRect.left + Math.min(12, locRect.width / 2);
    const y1 = locRect.top - wrapRect.top;
    // 终点落在定位点下沿，箭头尖端正好抵住地图上的圆点
    const x2 = mapRect.left - wrapRect.left + markerPoint.x;
    const y2 = mapRect.top - wrapRect.top + markerPoint.y + 8;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const distance = Math.hypot(dx, dy) || 1;
    const bend = Math.min(90, Math.max(24, distance * 0.16));
    const direction = x2 >= x1 ? 1 : -1;
    const cx = (x1 + x2) / 2 + (-dy / distance) * bend * direction;
    const cy = (y1 + y2) / 2 + (dx / distance) * bend * direction;
    setLocatePath({ path: `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`, x2, y2 });
  }, [activeFootprintId, markerPoint]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(updateLocatePath);
    window.addEventListener('resize', updateLocatePath);
    window.addEventListener('scroll', updateLocatePath, true);
    const observer = typeof ResizeObserver !== 'undefined' && timelineSlotRef.current
      ? new ResizeObserver(updateLocatePath)
      : null;
    if (observer && timelineSlotRef.current) observer.observe(timelineSlotRef.current);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', updateLocatePath);
      window.removeEventListener('scroll', updateLocatePath, true);
      observer?.disconnect();
    };
  }, [updateLocatePath]);

  const searchFootprints = async (value: string) => {
    const q = value.trim();
    setLoading(true);
    setError('');
    try {
      const sp = new URLSearchParams();
      if (q) sp.set('keyword', q);
      const res = await fetch(`${API_BASE}/footprints${sp.size ? `?${sp.toString()}` : ''}`, {
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      setRows(Array.isArray(json?.data) ? json.data : []);
    } catch {
      setError('搜索失败，请稍后重试。');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    searchFootprints(keyword);
  };

  return (
    <div className="footprint-page">
      <PageTitle
        title="足迹"
        icon="fa-sharp fa-light fa-map-location-dot"
        meta={<><strong>{rows.length}</strong> 个足迹</>}
        actions={
          <form className="footprint-search" onSubmit={handleSubmit}>
            <i className="fa-regular fa-magnifying-glass" aria-hidden="true" />
            <input
              name="keyword"
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="搜索城市、国家"
            />
            <button type="submit" disabled={loading}>{loading ? '搜索中' : '搜索'}</button>
          </form>
        }
      />

      <div className="footprint-page-body">
        {!enabled && (
          <div className="footprint-disabled">
            <i className="fa-regular fa-map-location-dot" aria-hidden="true" />
            <span>足迹功能尚未启用。可在后台「设置 → 足迹」开启。</span>
          </div>
        )}

        {error && <div className="footprint-disabled">{error}</div>}

        <div ref={locateWrapRef} className="footprint-locate-wrap">
          <svg className="footprint-locate-line" aria-hidden="true">
            <defs>
              <marker
                id="footprint-locate-arrow"
                markerWidth="10"
                markerHeight="10"
                refX="8"
                refY="5"
                orient="auto"
                markerUnits="strokeWidth"
              >
                <path d="M0,0 L10,5 L0,10 Z" fill="currentColor" />
              </marker>
            </defs>
            {locatePath && (
              <path
                className="footprint-locate-path"
                d={locatePath.path}
                markerEnd="url(#footprint-locate-arrow)"
              />
            )}
          </svg>
          <div ref={mapSlotRef}>
            <FootprintMap
              points={mapPoints}
              token={enabled ? mapboxToken : ''}
              apiUrl={mapboxApiUrl}
              apiKey={enabled ? amapJsKey : ''}
              securityCode={enabled ? amapSecurityCode : ''}
              center={center}
              zoom={Number.isFinite(zoom) ? zoom : 3}
              activePointId={activeFootprintId}
              onActiveMarkerChange={setMarkerPoint}
            />
          </div>
          <div ref={timelineSlotRef}>
            <FootprintTimeline
              items={timelineItems}
              activeItemId={activeFootprintId}
              onActiveItemChange={setActiveFootprintId}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
