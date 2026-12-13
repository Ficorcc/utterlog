'use client';

import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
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
  // 拖动中的指针位置（0–1），松手后清空
  const [dragPct, setDragPct] = useState<number | null>(null);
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
  // 拖动过程中用指针位置驱动进度条显示，别让播放进度把滑块拽回真实播放位置
  const shownRatio = isDragging && dragPct !== null ? dragPct : p.pct;
  const shownTime = isDragging && dragPct !== null ? dragPct * p.dur : p.time;
  const pct = shownRatio * 100;

  // seek 会随 dur 变化重建，拖动过程中要用最新的一份（否则 dur 变了会跳）
  const seekRef = useRef(p.seek);
  seekRef.current = p.seek;

  // 比例一律按「可视进度条」的 rect 算：不能用事件目标自己的 rect
  // ——滑块只有 11px 宽，拿它算会把进度打到 0% 或 100%（旧代码的坑）
  const ratioAt = (clientX: number) => {
    const bar = progressBarRef.current;
    if (!bar) return null;
    const rect = bar.getBoundingClientRect();
    if (!rect.width) return null;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const seekTo = (clientX: number) => {
    const ratio = ratioAt(clientX);
    if (ratio === null) return;
    setDragPct(ratio);
    seekRef.current(ratio);
  };

  // 拖动：鼠标 / 触摸全程跟手，松手结束（与音乐页播放器同一套做法）
  useEffect(() => {
    if (!isDragging) return;
    const move = (e: MouseEvent | TouchEvent) => {
      if ('touches' in e) {
        // 触摸时阻止页面跟着滚动
        if (e.cancelable) e.preventDefault();
        seekTo(e.touches[0]?.clientX ?? 0);
        return;
      }
      seekTo(e.clientX);
    };
    const up = () => { setIsDragging(false); setDragPct(null); };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
    document.addEventListener('touchmove', move, { passive: false });
    document.addEventListener('touchend', up);
    document.addEventListener('touchcancel', up);
    return () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.removeEventListener('touchmove', move);
      document.removeEventListener('touchend', up);
      document.removeEventListener('touchcancel', up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDragging]);

  const onDragStart = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(true);
    seekTo(e.clientX);
  };
  const onDragStartTouch = (e: React.TouchEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(true);
    seekTo(e.touches[0]?.clientX ?? 0);
  };
  const onBarClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const ratio = ratioAt(e.clientX);
    if (ratio === null) return;
    seekRef.current(ratio);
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
        onDurationChange={p.onDurationChange}
        onEnded={p.onEnded}
        onError={(e) => {
          const audio = e.currentTarget;
          const errCode = audio.error?.code;
          const errMsg = ['ABORTED', 'NETWORK', 'DECODE', 'SRC_NOT_SUPPORTED'][errCode ? errCode - 1 : 3] || 'UNKNOWN';
          console.warn(`[AboutMusic] 音源加载失败 (${errMsg}):`, song?.title, song?.url);
          setTimeout(() => p.next(), 1000);
        }}
      />

      {/* ── 唱片机（转动的专辑封面 + 唱臂 + 中心按钮） ── */}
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
          {/* 唱臂素材固有尺寸 305×555（public/images/music/tonearm.png） */}
          <img src="/images/music/tonearm.png" alt="" width={305} height={555} loading="lazy" decoding="async" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
        </motion.div>

        {/* 盘面：外圈 16px 红环固定不转，环内是黑胶/封面一起转
            （封面图缩在红环以内，没封面就只剩黑胶纹路） */}
        <div
          onClick={p.toggle}
          title={p.playing ? '暂停' : '播放'}
          style={{
            position: 'absolute', inset: 0, borderRadius: '50%', cursor: 'pointer', overflow: 'hidden',
            boxShadow: 'inset 0 0 0 16px #b91c1c, 0 18px 50px rgba(0,0,0,0.45)',
          }}
        >
          <div
            style={{
              position: 'absolute', inset: 16, borderRadius: '50%', overflow: 'hidden',
              background: 'repeating-radial-gradient(circle at center, #101010 0 3px, #1b1b1b 3px 5px)',
              animation: p.playing ? 'vinyl-spin 10s linear infinite' : 'none',
            }}
          >
            {cover ? (
              /* 唱片盘内圈是 232−16×2 = 200 的正方形，封面按 cover 裁成正方形，
                 属性里写同一个盒子尺寸，避免封面到达时唱片跳动。 */
              <img
                src={cover} alt={song?.title || ''}
                width={200} height={200}
                loading="lazy" decoding="async"
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                onError={(e) => { e.currentTarget.style.display = 'none'; }}
              />
            ) : null}
            {/* 黑胶纹路暗角：压在封面上，保留唱片质感 */}
            <div
              style={{
                position: 'absolute', inset: 0, pointerEvents: 'none',
                background: 'repeating-radial-gradient(circle at center, rgba(255,255,255,0.045) 0 3px, rgba(0,0,0,0.07) 3px 5px)',
              }}
            />
            {/* 中心压暗，让播放键更清楚 */}
            <div
              style={{
                position: 'absolute', inset: 0, pointerEvents: 'none', borderRadius: '50%',
                background: 'radial-gradient(circle at center, rgba(0,0,0,0.34) 0 26%, rgba(0,0,0,0) 58%)',
              }}
            />
          </div>
        </div>

        {/* 中央播放/暂停按钮：叠在盘面上，不跟着封面一起转 */}
        <button
          onClick={(e) => { e.stopPropagation(); p.toggle(); }}
          aria-label={p.playing ? '暂停' : '播放'}
          style={{
            position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', zIndex: 3,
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
          <span>{p.fmt(shownTime)}</span>
          <span>{p.fmt(p.dur)}</span>
        </div>
        {/* 拖动热区：比可视条高，鼠标 / 手指都抓得住；
            touch-action:none 让手指拖动时页面不跟着滚 */}
        <div
          onClick={onBarClick} onMouseDown={onDragStart} onTouchStart={onDragStartTouch}
          style={{
            padding: '9px 0', cursor: 'pointer',
            touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none',
          }}
        >
          <div
            ref={progressBarRef}
            style={{ height: 3, background: 'var(--ap-track)', borderRadius: 9999, position: 'relative' }}
          >
            <div style={{ height: '100%', background: 'var(--ap-fill)', borderRadius: 9999, width: `${pct}%` }} />
            <div
              style={{
                position: 'absolute', top: '50%', left: `${pct}%`,
                width: 11, height: 11, background: '#fff', borderRadius: '50%',
                boxShadow: '0 1px 3px rgba(0,0,0,0.4)',
                transform: `translate(-50%, -50%) scale(${isDragging ? 1.4 : 1})`,
                transition: 'transform 0.15s', cursor: 'pointer',
                // 事件交给外层热区统一处理，避免拿滑块自己的 rect 算比例
                pointerEvents: 'none',
              }}
            />
          </div>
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
