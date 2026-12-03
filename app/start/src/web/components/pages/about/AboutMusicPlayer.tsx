'use client';

import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { usePlayer } from '../music/hooks/usePlayer';
import { notifyAudioPlaying, onOtherAudioPlaying } from '../music/player-singleton';

/**
 * 关于页「最近喜欢」内嵌播放器 —— panyuye.com 式唱片机视觉：
 * 大黑胶唱片（同心纹理）+ 白色唱臂 + 中心封面与播放/暂停按钮。
 * 复用 usePlayer 播放逻辑与音乐页素材（tonearm / record-border），
 * 自包含深色卡片（无全屏模糊背景），下方附可点选歌单。
 */
export default function AboutMusicPlayer({ items }: { items?: any[] }) {
  const p = usePlayer(items);
  const progressBarRef = useRef<HTMLDivElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  // 全局单实例协调（与音乐页播放器互斥）
  const instanceId = useRef(`about-${Math.random().toString(36).slice(2, 10)}`).current;
  const pauseRef = useRef(p.pause);
  pauseRef.current = p.pause;
  useEffect(() => onOtherAudioPlaying(instanceId, () => pauseRef.current()), [instanceId]);
  useEffect(() => {
    if (p.playing) notifyAudioPlaying(instanceId);
  }, [p.playing, instanceId]);

  const song = p.song;
  const cover = song?.cover || '';
  const pct = p.pct * 100;

  const onDragStart = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(true);
    if (progressBarRef.current) {
      const rect = progressBarRef.current.getBoundingClientRect();
      p.seek(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)));
    }
  };
  // 2026-12-03：原来写的是 DOM 的 `MouseEvent | TouchEvent`（lib.dom 全局类型），
  // 但调用处传的是 React 合成事件（React.TouchEvent<HTMLDivElement>），两者不兼容
  // → TS2345。改成 React 事件类型后，touches[0].clientX / clientX 都能直接取到。
  const onDragMove = (e: React.MouseEvent<HTMLDivElement> | React.TouchEvent<HTMLDivElement>) => {
    if (!progressBarRef.current) return;
    const rect = progressBarRef.current.getBoundingClientRect();
    const x = 'touches' in e ? (e.touches[0]?.clientX ?? 0) : e.clientX;
    p.seek(Math.max(0, Math.min(1, (x - rect.left) / rect.width)));
  };
  const onDragEnd = () => setIsDragging(false);
  const onBarClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    p.seek(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)));
  };
  const onDragStartTouch = (e: React.TouchEvent<HTMLDivElement>) => {
    setIsDragging(true);
    if (progressBarRef.current) {
      const rect = progressBarRef.current.getBoundingClientRect();
      p.seek(Math.max(0, Math.min(1, (e.touches[0].clientX - rect.left) / rect.width)));
    }
  };

  const ctrlBtn: React.CSSProperties = {
    background: 'none', border: 'none', cursor: 'pointer',
    color: 'var(--ap-sub)', transition: 'all .3s', padding: 4,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  };

  if (!items || items.length === 0) {
    return <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-dim)' }}>暂无音乐</p>;
  }

  return (
    <div style={{
      background: 'var(--ap-card-bg)',
      borderRadius: 16, overflow: 'hidden',
      border: '1px solid var(--ap-card-border)',
    }}>
      <audio
        ref={p.audioRef}
        src={song?.url || undefined}
        style={{ display: 'none' }}
        onTimeUpdate={p.onTimeUpdate}
        onLoadedMetadata={p.onLoadedMetadata}
        onEnded={p.onEnded}
        onError={(e) => {
          const audio = e.currentTarget;
          const errCode = audio.error?.code;
          const errMsg = ['ABORTED', 'NETWORK', 'DECODE', 'SRC_NOT_SUPPORTED'][errCode ? errCode - 1 : 3] || 'UNKNOWN';
          console.warn(`[AboutMusic] 音源加载失败 (${errMsg}):`, song?.title, song?.url);
          setTimeout(() => p.next(), 1000);
        }}
      />

      {/* ── 唱片机（大黑胶 + 唱臂 + 中心按钮） ── */}
      <div style={{ position: 'relative', width: 232, height: 232, margin: '30px auto 0' }}>
        {/* 唱臂：右上轴点，播放时落针到唱片上 */}
        <motion.div
          initial={false}
          animate={{ rotate: p.playing ? 30 : 14 }}
          transition={{ type: 'spring', stiffness: 80, damping: 12 }}
          style={{
            position: 'absolute', top: -22, right: -18, zIndex: 5,
            width: 118, height: 150, pointerEvents: 'none',
            transformOrigin: '78% 12%',
          }}
        >
          <img src="/images/music/tonearm.png" alt="" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
        </motion.div>

        {/* 黑胶唱片 */}
        <div
          onClick={p.toggle}
          title={p.playing ? '暂停' : '播放'}
          style={{
            position: 'absolute', inset: 0, borderRadius: '50%', cursor: 'pointer',
            background: 'repeating-radial-gradient(circle at center, #101010 0 3px, #1b1b1b 3px 5px)',
            boxShadow: 'inset 0 0 0 32px #b91c1c, 0 18px 50px rgba(0,0,0,0.45)',
            animation: p.playing ? 'vinyl-spin 10s linear infinite' : 'none',
          }}
        >
          {/* 黑胶纹路盘（红环内的中心黑盘） */}
          <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', width: 96, height: 96, borderRadius: '50%', overflow: 'hidden', background: 'repeating-radial-gradient(circle at center, #0d0d0d 0 2px, #171717 2px 4px)' }} />
          {/* 中心封面（图片加载失败时回退图标） */}
          <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', width: 88, height: 88, borderRadius: '50%', overflow: 'hidden', border: '3px solid rgba(255,255,255,0.08)', background: '#1f2937' }}>
            <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <i className="fa-solid fa-music" style={{ color: '#6b7280', fontSize: 22 }} />
            </div>
            {cover && (
              <img
                src={cover} alt={song?.title || ''}
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }}
                onError={(e) => { e.currentTarget.style.display = 'none'; }}
              />
            )}
          </div>
          {/* 中央播放/暂停按钮 */}
          <button
            onClick={(e) => { e.stopPropagation(); p.toggle(); }}
            aria-label={p.playing ? '暂停' : '播放'}
            style={{
              position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)',
              width: 52, height: 52, borderRadius: '50%', cursor: 'pointer',
              background: 'rgba(18,18,18,0.38)',
              backdropFilter: 'blur(10px) saturate(1.3)',
              WebkitBackdropFilter: 'blur(10px) saturate(1.3)',
              border: '1px solid rgba(255,255,255,0.32)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              transition: 'background .2s', boxShadow: '0 4px 18px rgba(0,0,0,0.35)',
            }}
            onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(18,18,18,0.6)'; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = 'rgba(18,18,18,0.38)'; }}
          >
            {p.playing
              ? <span style={{ display: 'flex', gap: 5 }} aria-hidden="true">
                  <span style={{ width: 5, height: 18, background: '#fff', borderRadius: 1 }} />
                  <span style={{ width: 5, height: 18, background: '#fff', borderRadius: 1 }} />
                </span>
              : <i className="fa-solid fa-play" style={{ color: '#fff', fontSize: 18, marginLeft: 3 }} />}
          </button>
        </div>
      </div>

      {/* ── 歌名 / 艺人 ── */}
      <div style={{ textAlign: 'center', marginTop: 16, padding: '0 24px' }}>
        <h4 style={{ margin: 0, color: 'var(--ap-title)', fontSize: 16, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {song?.title || '未选择歌曲'}
        </h4>
        <p style={{ margin: '3px 0 0', color: 'var(--ap-sub)', fontSize: 13 }}>{song?.artist || ''}</p>
      </div>

      {/* ── 时间 + 进度 ── */}
      <div style={{ padding: '14px 26px 0' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--ap-sub)', fontSize: 12, marginBottom: 6 }}>
          <span>{p.fmt(p.time)}</span>
          <span>{p.fmt(p.dur)}</span>
        </div>
        <div
          ref={progressBarRef} onClick={onBarClick}
          style={{ height: 3, background: 'var(--ap-track)', borderRadius: 9999, cursor: 'pointer', position: 'relative' }}
        >
          <div style={{ height: '100%', background: 'var(--ap-fill)', borderRadius: 9999, width: `${pct}%` }} />
          <div
            onClick={onBarClick} onMouseDown={onDragStart}
            onTouchStart={onDragStartTouch}
            onTouchMove={isDragging ? (e) => onDragMove(e) : undefined} onTouchEnd={onDragEnd}
            style={{
              position: 'absolute', top: '50%', left: `${pct}%`,
              width: 11, height: 11, background: '#fff', borderRadius: '50%',
              boxShadow: '0 1px 3px rgba(0,0,0,0.4)',
              transform: `translate(-50%, -50%) scale(${isDragging ? 1.4 : 1})`,
              transition: 'transform 0.15s', cursor: 'pointer',
            }}
          />
        </div>
        {/* 播放模式 + 上下曲 */}
        <div style={{ display: 'flex', justifyContent: 'center', gap: 14, marginTop: 10 }}>
          <button className="music-ctrl-btn" onClick={p.cycleMode} aria-label={p.modeLabel[p.mode]} title={p.modeLabel[p.mode]} style={ctrlBtn}>
            {p.mode === 'order' && <i className="fa-solid fa-repeat" style={{ fontSize: 14 }} />}
            {p.mode === 'random' && <i className="fa-solid fa-shuffle" style={{ fontSize: 14 }} />}
            {p.mode === 'single' && <i className="fa-solid fa-repeat-1" style={{ fontSize: 14 }} />}
          </button>
          <button className="music-ctrl-btn" onClick={p.prev} aria-label="上一曲" style={ctrlBtn}>
            <i className="fa-solid fa-backward-step" style={{ fontSize: 16 }} />
          </button>
          <button className="music-ctrl-btn" onClick={p.next} aria-label="下一曲" style={ctrlBtn}>
            <i className="fa-solid fa-forward-step" style={{ fontSize: 16 }} />
          </button>
        </div>
      </div>

      {/* ── 歌单列表 ── */}
      <div style={{ borderTop: '1px solid var(--ap-list-border)', marginTop: 14, maxHeight: 180, overflowY: 'auto' }}>
        {(p.playlist || []).map((s: any, i: number) => (
          <div
            key={s.id || i}
            className={`about-player-row${i === p.idx ? ' active' : ''}`}
            onClick={() => { if (i !== p.idx) p.play?.(i); }}
          >
            <span style={{ fontSize: 11, color: 'var(--ap-row-sub)', width: 18 }}>{String(i + 1).padStart(2, '0')}</span>
            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12.5, color: i === p.idx ? 'var(--ap-title)' : 'var(--ap-row)' }}>
              {s.title}
            </span>
            <span style={{ fontSize: 11, color: 'var(--ap-row-sub)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '30%' }}>{s.artist}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
