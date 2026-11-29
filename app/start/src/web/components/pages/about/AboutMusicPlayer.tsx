'use client';

import { useRef, useState } from 'react';
import { usePlayer } from '../music/hooks/usePlayer';
import { notifyAudioPlaying, onOtherAudioPlaying } from '../music/player-singleton';

/**
 * 关于页「最近喜欢」内嵌播放器 —— 音乐页播放器的紧凑版。
 * 复用 usePlayer 播放逻辑与唱片视觉（自包含深色卡片，无全屏模糊背景）：
 * 唱片 + 歌名 + 进度条 + 播放控制，下方可点选的歌单列表。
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
  const onDragMove = (e: MouseEvent | TouchEvent) => {
    if (!progressBarRef.current) return;
    const rect = progressBarRef.current.getBoundingClientRect();
    const x = 'touches' in e ? e.touches[0].clientX : e.clientX;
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
    color: '#999', transition: 'all .3s', padding: 4,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  };

  if (!items || items.length === 0) {
    return <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-dim)' }}>暂无音乐</p>;
  }

  return (
    <div style={{
      background: '#0e0e0e', borderRadius: 16, overflow: 'hidden',
      border: '1px solid rgba(255,255,255,0.06)',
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

      <div style={{ display: 'flex', alignItems: 'center', gap: 18, padding: '18px 20px 14px' }}>
        {/* 唱片 */}
        <div style={{ position: 'relative', width: 112, height: 112, flexShrink: 0 }}>
          <div style={{
            position: 'relative', width: '100%', height: '100%', borderRadius: '50%',
            animation: p.playing ? 'vinyl-spin 10s linear infinite' : 'none',
          }}>
            <div style={{ position: 'absolute', inset: 0, borderRadius: '50%', overflow: 'hidden' }}>
              {cover ? (
                <img src={cover} alt={song?.title || ''} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} />
              ) : (
                <div style={{ position: 'absolute', inset: 0, background: '#1f2937', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <i className="fa-solid fa-music" style={{ color: '#4b5563', fontSize: 24 }} />
                </div>
              )}
            </div>
            <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <div style={{ width: 24, height: 24, background: '#000', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <div style={{ width: 9, height: 9, background: '#fff', borderRadius: '50%' }} />
              </div>
            </div>
          </div>
          <div style={{ position: 'absolute', inset: -8, borderRadius: '50%', pointerEvents: 'none' }}>
            <img src="/images/music/record-border.png" alt="" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
          </div>
        </div>

        {/* 信息 + 控制 */}
        <div style={{ flex: 1, minWidth: 0 }}>
          <h4 style={{ margin: 0, color: '#eee', fontSize: 16, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {song?.title || '未选择歌曲'}
          </h4>
          <p style={{ margin: '2px 0 0', color: '#888', fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {song?.artist || ''}
          </p>

          <div style={{ display: 'flex', justifyContent: 'space-between', color: '#888', fontSize: 12, margin: '14px 0 6px' }}>
            <span>{p.fmt(p.time)}</span>
            <span>{p.fmt(p.dur)}</span>
          </div>
          <div
            ref={progressBarRef} onClick={onBarClick}
            style={{ height: 3, background: 'rgba(255,255,255,0.2)', borderRadius: 9999, cursor: 'pointer', position: 'relative' }}
          >
            <div style={{ height: '100%', background: '#fff', borderRadius: 9999, width: `${pct}%` }} />
            <div
              onClick={onBarClick} onMouseDown={onDragStart} onMouseMove={isDragging ? onDragMove : undefined}
              onMouseUp={onDragEnd} onTouchStart={onDragStartTouch}
              onTouchMove={isDragging ? (e) => onDragMove(e) : undefined} onTouchEnd={onDragEnd}
              style={{
                position: 'absolute', top: '50%', left: `${pct}%`,
                width: 11, height: 11, background: '#fff', borderRadius: '50%',
                boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
                transform: `translate(-50%, -50%) scale(${isDragging ? 1.4 : 1})`,
                transition: 'transform 0.15s', cursor: 'pointer',
              }}
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, marginTop: 12 }}>
            <button className="music-ctrl-btn" onClick={p.cycleMode} aria-label={p.modeLabel[p.mode]} title={p.modeLabel[p.mode]} style={ctrlBtn}>
              {p.mode === 'order' && <i className="fa-solid fa-repeat" style={{ fontSize: 15 }} />}
              {p.mode === 'random' && <i className="fa-solid fa-shuffle" style={{ fontSize: 15 }} />}
              {p.mode === 'single' && <i className="fa-solid fa-repeat-1" style={{ fontSize: 15 }} />}
            </button>
            <button className="music-ctrl-btn" onClick={p.prev} aria-label="上一曲" style={ctrlBtn}>
              <i className="fa-solid fa-backward-step" style={{ fontSize: 18 }} />
            </button>
            <button onClick={p.toggle} aria-label={p.playing ? '暂停' : '播放'}
              style={{ background: '#fff', color: '#111', border: 'none', cursor: 'pointer', padding: 11, borderRadius: '50%', transition: 'all .2s', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              {p.playing ? <i className="fa-solid fa-pause" style={{ fontSize: 16 }} /> : <i className="fa-solid fa-play" style={{ fontSize: 16 }} />}
            </button>
            <button className="music-ctrl-btn" onClick={p.next} aria-label="下一曲" style={ctrlBtn}>
              <i className="fa-solid fa-forward-step" style={{ fontSize: 18 }} />
            </button>
          </div>
        </div>
      </div>

      {/* 歌单列表 */}
      <div style={{ borderTop: '1px solid rgba(255,255,255,0.06)', maxHeight: 200, overflowY: 'auto' }}>
        {(p.playlist || []).map((s: any, i: number) => (
          <div
            key={s.id || i}
            onClick={() => { p.setIdx?.(i); if (i !== p.idx) { p.setIdx?.(i); setTimeout(() => p.toggle(), 0); } }}
            style={{
              display: 'flex', alignItems: 'center', gap: 10,
              padding: '8px 20px', cursor: 'pointer',
              background: i === p.idx ? 'rgba(255,255,255,0.08)' : 'transparent',
              transition: 'background .2s',
            }}
            onMouseEnter={(e) => { e.currentTarget.style.background = i === p.idx ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.04)'; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = i === p.idx ? 'rgba(255,255,255,0.08)' : 'transparent'; }}
          >
            <span style={{ fontSize: 11, color: '#666', width: 18 }}>{String(i + 1).padStart(2, '0')}</span>
            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12.5, color: i === p.idx ? '#fff' : '#aaa' }}>
              {s.title}
            </span>
            <span style={{ fontSize: 11, color: '#666', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '30%' }}>{s.artist}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
