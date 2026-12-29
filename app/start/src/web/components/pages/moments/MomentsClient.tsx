'use client';

import { useCallback, useEffect, useMemo, useState, useRef, memo } from 'react';
import { momentsApi, mediaApi, geoApi } from '@/lib/api';
import { useAuthStore } from '@/lib/store';
import { useThemeContext } from '@/lib/theme-context';
import { datePartsInTimeZone } from '@/lib/timezone';
import { formatRelativeTime } from '@/lib/relative-time';
import PageTitle from '@/components/blog/PageTitle';
import CommentCaptcha from '@/components/blog/CommentCaptcha';
import Lightbox from '@/components/blog/Lightbox';
import ResilientImage from '@/components/blog/ResilientImage';
import { useFocusTrap } from '@/components/ui/Modal';
import { MomentCommentRow, MomentReplyCard } from './MomentComments';
import { ShanYingRecentHeatmap } from '@/themes/ShanYing/shanying-shared';
import toast from 'react-hot-toast';

const MOMENTS_CACHE_TTL = 60_000;
const DEFAULT_TAGS = ['随想', '技术', '生活', '阅读'];

let momentsPageCache: {
  moments: any[];
  tags: string[];
  fetchedAt: number;
} | null = null;

function parseImages(m: any): string[] {
  if (!m.images) return [];
  if (Array.isArray(m.images)) return m.images;
  if (typeof m.images === 'string') {
    let str = m.images;
    // Decode base64 if it looks like older API payloads that encoded pg arrays this way.
    if (/^[A-Za-z0-9+/]+=*$/.test(str) && !str.startsWith('http') && !str.startsWith('{')) {
      try { str = atob(str); } catch {}
    }
    // Parse PostgreSQL array literal: {url1,url2}
    if (str.startsWith('{') && str.endsWith('}')) {
      const inner = str.slice(1, -1);
      if (!inner || inner === '') return [];
      return inner.split(',').map((s: string) => s.replace(/^"|"$/g, '').trim()).filter(Boolean);
    }
    // Try JSON array
    try { const parsed = JSON.parse(str); if (Array.isArray(parsed)) return parsed; } catch {}
    // Comma-separated fallback
    return str.split(',').map((s: string) => s.trim()).filter((s: string) => s.startsWith('http'));
  }
  return [];
}

const rotations = [-2.5, 1.8, -1.2, 2.4, -0.8, 1.5, -2.0, 0.6, -1.6, 2.1, -0.5, 1.9];
const tagColors = [
  { bg: '#4a9e8e', text: '#fff' },  // 青绿
  { bg: '#c4956a', text: '#fff' },  // 驼色
  { bg: '#8b7ec8', text: '#fff' },  // 紫色
  { bg: '#d4837a', text: '#fff' },  // 珊瑚
  { bg: '#6b9dbd', text: '#fff' },  // 天蓝
  { bg: '#9aab68', text: '#fff' },  // 橄榄
  { bg: '#e07850', text: '#fff' },  // 橙红
  { bg: '#5b8c5a', text: '#fff' },  // 森绿
  { bg: '#b07aaf', text: '#fff' },  // 粉紫
  { bg: '#c9a035', text: '#fff' },  // 金黄
  { bg: '#7286a0', text: '#fff' },  // 灰蓝
  { bg: '#d46b8c', text: '#fff' },  // 玫红
  { bg: '#5c9e9e', text: '#fff' },  // 蓝绿
  { bg: '#a0855b', text: '#fff' },  // 棕色
  { bg: '#6a7fc1', text: '#fff' },  // 靛蓝
  { bg: '#c75c5c', text: '#fff' },  // 赤红
];

// 为每个标签生成稳定且分散的颜色
function getTagColor(tag: string) {
  let hash = 0;
  for (let i = 0; i < tag.length; i++) hash = ((hash << 5) - hash + tag.charCodeAt(i) * 31) >>> 0;
  return tagColors[hash % tagColors.length];
}

function formatMomentSource(source?: string | null) {
  const raw = String(source || '').trim();
  if (!raw) return '';
  const normalized = raw.toLowerCase();
  if (raw === '网页' || ['local', 'web', 'browser'].includes(normalized)) return '网页';
  if (normalized === 'telegram') return 'Telegram';
  return raw;
}

function momentCardHeight(moment: any) {
  return momentCardHeightForImages(parseImages(moment).length);
}

function momentCardHeightForImages(imageCount: number) {
  if (imageCount >= 3) return 440;
  if (imageCount > 0) return 330;
  return 310;
}

/** 没有评论时的占位数组：必须复用同一个引用，否则 memo 每次都失效。 */
const NO_COMMENTS: any[] = [];

function getMomentPositions(moments: any[], cols = 4) {
  const cardW = 250;
  const gapX = 35;
  const gapY = 30;
  const rowHeights: number[] = [];
  moments.forEach((moment, index) => {
    const row = Math.floor(index / cols);
    rowHeights[row] = Math.max(rowHeights[row] || 0, momentCardHeight(moment));
  });
  const rowOffsets: number[] = [];
  let nextOffset = 0;
  rowHeights.forEach((height, index) => {
    rowOffsets[index] = nextOffset;
    nextOffset += height + gapY;
  });
  const positions: { x: number; y: number; rotation: number }[] = [];
  for (let i = 0; i < moments.length; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const seed = i * 11 + 7;
    const offsetX = ((seed * 13) % 50) - 25;
    const offsetY = ((seed * 19) % 40) - 20;
    positions.push({
      x: col * (cardW + gapX) + offsetX,
      y: rowOffsets[row] + offsetY,
      rotation: rotations[i % rotations.length],
    });
  }
  return { positions, height: Math.max(0, nextOffset - gapY) + 80 };
}

type MomentsPageProps = {
  boot?: unknown;
  initialLoaded?: boolean;
  initialMoments?: any[];
  initialTags?: string[];
  initialFetchedAt?: number;
  /** 直接打开发布弹窗（测试与深链用；默认关闭） */
  initialComposerOpen?: boolean;
};

type MomentCardProps = {
  moment: any;
  index: number;
  /** 散落布局（桌面）还是竖排（移动端） */
  scattered: boolean;
  /** 这张卡是不是当前激活的那张 */
  isActive: boolean;
  /** 点赞请求在途 */
  liking: boolean;
  /** 评论面板是否展开 */
  commentsOpen: boolean;
  /** 评论是否在加载 */
  commentsLoading: boolean;
  /** 已加载的评论（空数组用共享常量，保证引用稳定） */
  comments: any[];
  onTagClick: (event: React.MouseEvent, tag: string) => void;
  onLike: (event: React.MouseEvent<HTMLButtonElement>, moment: any) => void;
  onToggleComments: (event: React.MouseEvent, moment: any, index: number) => void;
  onOpenComment: (event: React.MouseEvent | undefined, momentId: number, target?: any) => void;
  onOpenLightbox: (imgs: string[], index: number, originRect: DOMRect | null) => void;
};

/**
 * 单张说说卡片。
 *
 * memo 化是这里的关键：底栏避让要跟着滚动改一个 state，那次重渲染会把
 * 整页几十张卡片全部带一遍。props 只带「跟这张卡有关」的数据，
 * 回调一律是稳定的 useCallback，所以无关卡片的重渲染会被直接跳过。
 */
const MomentCard = memo(function MomentCard({
  moment,
  index,
  scattered,
  isActive,
  liking,
  commentsOpen,
  commentsLoading,
  comments,
  onTagClick,
  onLike,
  onToggleComments,
  onOpenComment,
  onOpenLightbox,
}: MomentCardProps) {
  const tag = moment.mood || null;
  const tagColor = tag ? getTagColor(tag) : null;
  const imgs = useMemo(() => parseImages(moment), [moment]);
  const sourceLabel = useMemo(() => formatMomentSource(moment.source), [moment]);
  const compactHeight = momentCardHeightForImages(imgs.length);
  const momentId = Number(moment.id);

  // 散落布局里卡片不许跨行覆盖：未激活时硬限制总高度并裁
  // 掉超长内容（文字配合 line-clamp 平滑截断），激活时解除
  // 限制看全部，z-index 升到最顶不会再压到任何邻居。
  // 外层 frame 不裁切，保留 tag badge 突出在卡角的设计；
  // 内层 clip 才是真正的内容容器并加 overflow: hidden。
  return (
    <div style={{ position: 'relative' }}>
      {/* Tag badge — 在 frame 之外，不被 inner clip 裁掉 */}
      {tag && tagColor && (
        <button
          onClick={(e) => onTagClick(e, tag)}
          style={{
            position: 'absolute', top: '-6px', right: '-6px', zIndex: 2,
            background: tagColor.bg, color: tagColor.text,
            fontSize: '10px', fontWeight: 600,
            padding: '3px 10px 3px 8px', borderRadius: '4px',
            letterSpacing: '0.03em', border: 'none', cursor: 'pointer',
            boxShadow: '0 2px 8px rgba(0,0,0,0.15)',
            display: 'flex', alignItems: 'center', gap: '3px',
          }}
        >
          <span style={{ fontSize: '11px' }}>+</span> {tag}
        </button>
      )}

      <div className="moment-card" style={{
        background: 'var(--community-surface, #fff)',
        borderRadius: '2px',
        boxShadow: isActive ? '0 12px 40px rgba(0,0,0,0.15)' : '0 2px 12px rgba(0,0,0,0.06)',
        maxHeight: scattered && !isActive ? `${compactHeight}px` : 'none',
        overflow: scattered && !isActive ? 'hidden' : 'visible',
      }}>
        {/* Text content */}
        <div style={{ padding: '20px 24px' }}>
          <div style={{ marginBottom: '12px' }}>
            <span suppressHydrationWarning style={{ fontSize: '10px', color: 'var(--community-muted, #9e9a93)', letterSpacing: '0.08em' }}>{formatRelativeTime(moment.created_at)}</span>
          </div>
          {moment.content && (
            <p style={{
              fontSize: '14px', lineHeight: 1.85, color: 'var(--community-text, #2b2a28)',
              whiteSpace: 'pre-wrap', wordBreak: 'break-word',
              margin: 0,
              ...(scattered && !isActive ? {
                display: '-webkit-box',
                WebkitLineClamp: imgs.length > 0 ? 2 : 6,
                WebkitBoxOrient: 'vertical' as const,
                overflow: 'hidden',
              } : {}),
            }}>{moment.content}</p>
          )}
          {(moment.location || sourceLabel) && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '14px', fontSize: '11px', color: 'var(--community-muted, #b8b4ad)' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                {moment.location && <><i className="fa-regular fa-location-dot" style={{ fontSize: '10px' }} />{moment.location}</>}
              </span>
              {sourceLabel && <span style={{ fontSize: '10px', color: 'var(--community-muted, #c4c0b8)' }}>via {sourceLabel}</span>}
            </div>
          )}
        </div>

        {/* Images */}
        {imgs.length === 1 && (
          <ResilientImage src={imgs[0]} alt="" onClick={(e) => { e.stopPropagation(); onOpenLightbox(imgs, 0, e.currentTarget.getBoundingClientRect()); }}
            style={{ width: '100%', aspectRatio: '16 / 9', objectFit: 'cover', cursor: 'zoom-in', display: 'block' }} />
        )}
        {imgs.length >= 2 && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '2px' }}>
            {imgs.map((url, idx) => (
              <ResilientImage key={idx} src={url} alt="" onClick={(e) => { e.stopPropagation(); onOpenLightbox(imgs, idx, e.currentTarget.getBoundingClientRect()); }}
                style={{ width: '100%', aspectRatio: '1', objectFit: 'cover', cursor: 'zoom-in', display: 'block' }} />
            ))}
          </div>
        )}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px', minHeight: '54px', padding: '10px 16px 14px', borderTop: '1px solid var(--community-border, #eee)' }}>
          <button
            type="button"
            onClick={(event) => onLike(event, moment)}
            disabled={liking}
            aria-pressed={Boolean(moment.liked)}
            aria-label={moment.liked ? '取消点赞' : '点赞'}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: '6px', minHeight: '30px', padding: '4px 10px',
              border: `1px solid ${moment.liked ? '#d94f66' : 'var(--community-border, #dedad4)'}`,
              borderRadius: '999px', background: moment.liked ? '#d94f66' : 'transparent',
              color: moment.liked ? '#fff' : 'var(--community-muted, #7a7670)', cursor: liking ? 'wait' : 'pointer',
              font: 'inherit', fontSize: '12px', fontWeight: 600, opacity: liking ? 0.7 : 1,
            }}
          >
            <i className={moment.liked ? 'fa-solid fa-heart' : 'fa-regular fa-heart'} aria-hidden="true" />
            <span>{Number(moment.like_count || 0)}</span>
          </button>
          <button
            type="button"
            onClick={(event) => onToggleComments(event, moment, index)}
            aria-expanded={commentsOpen}
            aria-label={commentsOpen ? '收起评论' : '展开评论'}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: '6px', minHeight: '30px', padding: '4px 10px',
              border: `1px solid ${commentsOpen ? '#4a9e8e' : 'var(--community-border, #dedad4)'}`,
              borderRadius: '999px', background: commentsOpen ? '#4a9e8e' : 'transparent',
              color: commentsOpen ? '#fff' : 'var(--community-muted, #7a7670)', cursor: 'pointer',
              font: 'inherit', fontSize: '12px', fontWeight: 600,
            }}
          >
            <i className="fa-regular fa-comment" aria-hidden="true" />
            <span>{Number(moment.comment_count || 0)}</span>
          </button>
        </div>
        {commentsOpen && (
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ borderTop: '1px solid var(--community-border, #eee)', padding: '14px 20px 16px', background: 'var(--community-soft, #faf9f6)' }}
          >
            {commentsLoading ? (
              <p style={{ margin: 0, fontSize: '12px', color: 'var(--community-muted, #9e9a93)', textAlign: 'center', padding: '10px 0' }}>评论加载中…</p>
            ) : comments.length === 0 ? (
              <p style={{ margin: '0 0 10px', fontSize: '12px', color: 'var(--community-muted, #9e9a93)', textAlign: 'center', padding: '6px 0' }}>还没有评论，来抢沙发～</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '12px' }}>
                {comments.map((c: any) => (
                  <MomentCommentRow
                    key={c.id}
                    comment={c}
                    timeText={formatRelativeTime(Number(c.created_at))}
                    onReply={(target) => onOpenComment(undefined, momentId, target)}
                  />
                ))}
              </div>
            )}
            <button
              type="button"
              onClick={(event) => onOpenComment(event, momentId)}
              style={{
                width: '100%', padding: '7px 0', fontSize: '12px', fontWeight: 600,
                border: '1px dashed var(--community-border, #dedad4)', borderRadius: '8px',
                background: 'transparent', color: 'var(--community-muted, #7a7670)', cursor: 'pointer',
              }}
            >
              <i className="fa-regular fa-pen-to-square" aria-hidden="true" style={{ marginRight: '5px' }} />写评论
            </button>
          </div>
        )}
      </div>
    </div>
  );
});

export default function MomentsPage({
  boot: _boot,
  initialLoaded = false,
  initialMoments = [],
  initialTags = [],
  initialFetchedAt = 0,
  initialComposerOpen = false,
}: MomentsPageProps) {
  const { timeZone, theme } = useThemeContext();
  const cachedMoments = momentsPageCache && Date.now() - momentsPageCache.fetchedAt < MOMENTS_CACHE_TTL ? momentsPageCache : null;
  const seededMoments = cachedMoments?.moments || initialMoments;
  const seededTags = cachedMoments?.tags?.length ? cachedMoments.tags : (initialTags.length ? initialTags : DEFAULT_TAGS);
  const [moments, setMoments] = useState<any[]>(seededMoments);
  const [loading, setLoading] = useState(!cachedMoments && !initialLoaded);
  const [showComposer, setShowComposer] = useState(Boolean(initialComposerOpen));
  const [content, setContent] = useState('');
  const [mood, setMood] = useState('');
  const [location, setLocation] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [locating, setLocating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [likingIds, setLikingIds] = useState<number[]>([]);

  // ── 说说评论：收缩面板 + 弹窗表单 ──
  const [openComments, setOpenComments] = useState<Set<number>>(new Set());
  const [commentsCache, setCommentsCache] = useState<Record<number, any[]>>({});
  const [commentLoadingIds, setCommentLoadingIds] = useState<number[]>([]);
  const [commentModal, setCommentModal] = useState<number | null>(null);
  // 被回复的那条评论：轻量 @提及模式，提交时把 @昵称 拼到内容最前面
  const [replyTarget, setReplyTarget] = useState<{ id: number; author_name: string; author_url?: string; content: string } | null>(null);
  const [commentForm, setCommentForm] = useState({ author_name: '', author_email: '', author_url: '', content: '' });
  const [commentFormError, setCommentFormError] = useState('');
  const [commentSubmitting, setCommentSubmitting] = useState(false);
  // 说说评论与文章评论同一套验证码（服务端 2026-12-30 起对说说评论也强制）。
  // captchaVersion 用来在提交失败后换一个全新的验证码 —— 旧的 challenge
  // 已经被服务端消费掉（PoW 一次性），不换就永远过不了。
  const [commentCaptcha, setCommentCaptcha] = useState<{ challenge: string; nonce: string; captcha_id?: string; captcha_code?: string } | null>(null);
  const [commentCaptchaVersion, setCommentCaptchaVersion] = useState(0);

  // 供 useCallback 稳定引用读取的镜像：评论缓存与加载中的 id 集合
  // 会被卡片回调读到，放进 ref 就不会让回调每次渲染都换身份。
  const commentsCacheRef = useRef(commentsCache);
  commentsCacheRef.current = commentsCache;
  const commentLoadingIdsRef = useRef(commentLoadingIds);
  commentLoadingIdsRef.current = commentLoadingIds;
  const likingIdsRef = useRef(likingIds);
  likingIdsRef.current = likingIds;

  const loadMomentComments = useCallback(async (momentId: number) => {
    if (commentLoadingIdsRef.current.includes(momentId)) return;
    setCommentLoadingIds((ids) => [...ids, momentId]);
    try {
      const r: any = await momentsApi.comments(momentId);
      setCommentsCache((cache) => ({ ...cache, [momentId]: r.data || [] }));
    } catch {} finally {
      setCommentLoadingIds((ids) => ids.filter((x) => x !== momentId));
    }
  }, []);

  const toggleMomentComments = useCallback((event: React.MouseEvent, m: any, index: number) => {
    event.stopPropagation();
    const id = Number(m.id);
    if (!Number.isInteger(id)) return;
    setActiveCard(index); // 桌面散落模式下激活卡片，避免展开面板被高度裁剪裁掉
    setOpenComments((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else {
        next.add(id);
        if (!commentsCacheRef.current[id]) void loadMomentComments(id);
      }
      return next;
    });
  }, [loadMomentComments]);

  const openCommentModal = useCallback((event: React.MouseEvent | undefined, momentId: number, target?: any) => {
    event?.stopPropagation();
    setCommentFormError('');
    // 每次打开都要重新过验证码：上一次的 challenge 已被服务端消费，
    // 留着旧结果只会让提交必然失败。
    setCommentCaptcha(null);
    setCommentCaptchaVersion((value) => value + 1);
    try {
      const saved = JSON.parse(localStorage.getItem('moment_commenter') || '{}');
      setCommentForm((f) => ({ ...f, author_name: saved.n || '', author_email: saved.e || '', author_url: saved.u || '' }));
    } catch {}
    // 回复模式：只记住被回复的那条，@提及在提交时拼进内容
    setReplyTarget(target ? {
      id: Number(target.id),
      author_name: String(target.author_name || '').trim(),
      author_url: target.author_url ? String(target.author_url) : '',
      content: String(target.content || ''),
    } : null);
    setCommentModal(momentId);
  }, []);

  const closeCommentModal = useCallback(() => {
    setCommentModal(null);
    setReplyTarget(null);
  }, []);

  const submitMomentComment = async () => {
    if (commentModal === null || commentSubmitting) return;
    if (!commentForm.author_name.trim()) { setCommentFormError('昵称不能为空'); return; }
    if (!commentForm.content.trim()) { setCommentFormError('评论内容不能为空'); return; }
    setCommentSubmitting(true);
    setCommentFormError('');
    const momentId = commentModal;
    // 回复：内容以 @昵称 开头（轻量提及，不改表结构）
    const mention = replyTarget ? `@${replyTarget.author_name} ` : '';
    try {
      const res: any = await momentsApi.addComment(momentId, {
        ...commentForm,
        content: `${mention}${commentForm.content.trim()}`,
        captcha_challenge: commentCaptcha?.challenge || '',
        captcha_nonce: commentCaptcha?.nonce || '',
        captcha_id: commentCaptcha?.captcha_id || '',
        captcha_code: commentCaptcha?.captcha_code || '',
      });
      const payload = res?.data ?? res;
      const status = String(payload?.status || 'pending');
      try {
        localStorage.setItem('moment_commenter', JSON.stringify({
          n: commentForm.author_name.trim(), e: commentForm.author_email.trim(), u: commentForm.author_url.trim(),
        }));
      } catch {}
      if (status === 'approved') {
        toast.success(replyTarget ? '回复成功' : '评论成功');
      } else {
        // 待审核的评论前台既不显示、也不计入卡片上的评论数
        // （后台列表实时数 approved 条数）。说「已提交」而不是「评论成功」，
        // 免得访客刷新页面发现评论不见了，以为没发出去。
        toast.success('评论已提交，审核通过后将显示');
      }
      setCommentModal(null);
      setReplyTarget(null);
      setCommentForm((f) => ({ ...f, content: '' }));
      setCommentCaptcha(null);
      setCommentCaptchaVersion((value) => value + 1);
      setCommentsCache((cache) => ({ ...cache, [momentId]: undefined as any })); // 强制重拉
      void loadMomentComments(momentId);
      // 只有已通过的评论才计数 —— 否则刷新一次数字又掉回去。
      if (status === 'approved') {
        setMoments((prev) => prev.map((x: any) => Number(x.id) === momentId
          ? { ...x, comment_count: Number(x.comment_count || 0) + 1 } : x));
      }
    } catch (err: any) {
      setCommentFormError(err?.response?.data?.error?.message || '评论失败，请稍后再试');
      // 验证码的 challenge 是一次性的：失败后必须换一个新的重验，
      // 否则拿着已消费的 challenge 再提交还是过不了。
      setCommentCaptcha(null);
      setCommentCaptchaVersion((value) => value + 1);
    } finally {
      setCommentSubmitting(false);
    }
  };

  // 真 <form> 的 submit 事件：回车提交与点「发表评论」按钮走同一条路。
  // 提交按钮是 type="submit"，点击时浏览器也会触发这个事件 ——
  // 按钮上不再挂 onClick，避免一次点击跑两遍。
  const handleCommentFormSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitMomentComment();
  };

  useEffect(() => {
    if (commentModal === null) return;
    const handleKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeCommentModal(); };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [commentModal]);

  const source = '网页'; // Auto-detected: 网页 for web, Telegram for bot
  const [tags, setTags] = useState<string[]>(seededTags);
  const [filterTag, setFilterTag] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // 发布说说弹窗的表单本体：回车提交时用它 requestSubmit()
  const composerFormRef = useRef<HTMLFormElement>(null);
  // 两个弹窗的容器：焦点陷阱挂在这上面
  const composerRef = useRef<HTMLDivElement>(null);
  const commentModalRef = useRef<HTMLDivElement>(null);

  // 焦点陷阱：发布弹窗与评论弹窗打开时把焦点锁在里面，
  // 关闭时还给打开前那个按钮。
  useFocusTrap({ active: showComposer, containerRef: composerRef, initialFocusRef: textareaRef });
  useFocusTrap({ active: commentModal !== null, containerRef: commentModalRef });

  // Lightbox state —— 用全站共享 <Lightbox> 组件（FLIP 缩放、键盘导航、
  // 滚动锁定、UI 按钮等全部由组件负责）。state 形态对齐 Lightbox 的
  // props：list 项 {src, alt}，外加 originRect 记被点缩略图视口位置
  // 让 FLIP open 能"从点击位置放大"、close 能"飞回原位"。
  const [lightbox, setLightbox] = useState<{
    list: { src: string; alt: string }[];
    index: number;
    originRect: DOMRect | null;
  } | null>(null);

  // Scattered card interaction
  const [activeCard, setActiveCard] = useState<number | null>(null);
  const [topZ, setTopZ] = useState(100);
  const [cardZs, setCardZs] = useState<Record<number, number>>({});
  // 给稳定的 useCallback 回调读取最新值用（避免回调每次渲染换身份）
  const activeCardRef = useRef(activeCard);
  activeCardRef.current = activeCard;
  const topZRef = useRef(topZ);
  topZRef.current = topZ;
  const cardZsRef = useRef(cardZs);
  cardZsRef.current = cardZs;
  const [isMobile, setIsMobile] = useState(false);
  // 列数随视口宽度自适应：<640=1, <960=2, <1280=3, 否则 4
  // ShanYing 内容区较窄，最多 3 列；其余主题按视口断点自适应。
  const [cols, setCols] = useState(
    theme.name === 'ShanYing' ? 3 : 4,
  );
  // 工具栏滚动避让 footer 用的上移量（footer 进入视口时按可见高度提升 toolbar）
  const [toolbarLift, setToolbarLift] = useState(0);

  // 日历筛选
  const [showCalendar, setShowCalendar] = useState(false);
  const [filterYear, setFilterYear] = useState<number | null>(null);
  const [filterMonth, setFilterMonth] = useState<number | null>(null);
  const calendarRef = useRef<HTMLDivElement>(null);
  // 标签筛选
  const [showTagPanel, setShowTagPanel] = useState(false);
  const tagPanelRef = useRef<HTMLDivElement>(null);

  const { isAuthenticated, user } = useAuthStore();
  const isAdmin = isAuthenticated && user?.role === 'admin';
  const momentHeatmap = useMemo(() => {
    const counts = new Map<string, number>();
    moments.forEach((moment) => {
      const parts = datePartsInTimeZone(moment.created_at, timeZone);
      if (!parts.year || !parts.month || !parts.day) return;
      const date = `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
      counts.set(date, (counts.get(date) || 0) + 1);
    });
    return Array.from(counts, ([date, count]) => ({ date, count }));
  }, [moments, timeZone]);

  useEffect(() => {
    if (!momentsPageCache && initialLoaded) {
      momentsPageCache = {
        moments: initialMoments,
        tags: initialTags.length ? initialTags : tags,
        fetchedAt: initialFetchedAt || Date.now(),
      };
    }
    const hasFreshCache = momentsPageCache && Date.now() - momentsPageCache.fetchedAt < MOMENTS_CACHE_TTL;
    fetchMoments({ silent: Boolean(hasFreshCache || initialLoaded) });
    fetchTags();
    // Nebula 主题强制对齐 960px 内容容器，最多 3 列；其他主题按视口断点
    const isNebula = theme?.name === 'Nebula';
    const check = () => {
      const w = window.innerWidth;
      setIsMobile(w < 768);
      if (w < 640) setCols(1);
      else if (w < 960) setCols(2);
      else if (isNebula || theme.name === 'ShanYing') setCols(3);
      else if (w < 1280) setCols(3);
      else setCols(4);
    };
    check();
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, [theme?.name]);

  // 工具栏避让 footer：监听 .blog-main 滚动，footer 露出多少 toolbar 就上抬多少
  //
  // scroll 事件的触发频率远高于渲染帧率（一帧能来十几次），每次都读
  // 4 个布局属性会强制重排，再 setState 把整页几十张卡片带一遍重渲染。
  // 这里用 requestAnimationFrame 把同一帧内的多次滚动合并成一次计算，
  // 卸载时把还没跑的那一帧撤掉。
  useEffect(() => {
    const scrollEl = document.querySelector('.blog-main') as HTMLElement | null;
    if (!scrollEl) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const footer = scrollEl.querySelector('footer') as HTMLElement | null;
      if (!footer) { setToolbarLift(0); return; }
      const fh = footer.offsetHeight;
      const scrollBottom = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight;
      // footer 顶边距视口底的距离 = scrollBottom（footer 完全在下方时 = fh）
      // 当 scrollBottom < fh 表示 footer 已露出 (fh - scrollBottom) 高度
      const lift = Math.max(0, fh - scrollBottom);
      // 量化到整像素：变化不足 1px 不值得触发一次重渲染
      setToolbarLift((prev) => (Math.round(lift) === prev ? prev : Math.round(lift)));
    };
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(read);
    };
    scrollEl.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    read();
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      scrollEl.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, []);

  // Close calendar / tag panel on click outside
  useEffect(() => {
    if (!showCalendar && !showTagPanel) return;
    const handler = (e: MouseEvent) => {
      if (showCalendar && calendarRef.current && !calendarRef.current.contains(e.target as Node)) setShowCalendar(false);
      if (showTagPanel && tagPanelRef.current && !tagPanelRef.current.contains(e.target as Node)) setShowTagPanel(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showCalendar, showTagPanel]);

  // Keyboard handler 只剩 composer 的 Escape；lightbox 的 Esc/←→ 已由
  // 共享 <Lightbox> 内部 useEffect 处理（document keydown listener）。
  useEffect(() => {
    if (!showComposer) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowComposer(false);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [showComposer]);

  const fetchMoments = async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    try {
      const r: any = await momentsApi.list({ per_page: 50 });
      const nextMoments = r.data || [];
      setMoments(nextMoments);
      momentsPageCache = {
        moments: nextMoments,
        tags,
        fetchedAt: Date.now(),
      };
    } catch {} finally {
      if (!opts?.silent) setLoading(false);
    }
  };

  const fetchTags = async () => {
    // 推荐标签 = 最近使用过的 mood 聚合（最多 8 个），不再写死。
    // 数据库里没说说时返回空，保留 useState 的默认值作兜底。
    try {
      const r: any = await momentsApi.recentTags(8);
      const rawList = (r.data || r) as any[];
      const list = Array.isArray(rawList)
        ? rawList.map((item) => typeof item === 'string' ? item : item?.name).filter(Boolean)
        : [];
      if (list.length > 0) {
        setTags(list);
        if (momentsPageCache) momentsPageCache = { ...momentsPageCache, tags: list };
      }
    } catch {}
  };

  const handlePublish = async () => {
    if (!content.trim() && images.length === 0) { toast.error('请输入内容或添加图片'); return; }
    setSubmitting(true);
    try {
      // 从内容中提取 #标签 作为 mood，支持中英文
      let finalContent = content.trim();
      let finalMood = mood;
      const hashMatch = finalContent.match(/#([\u4e00-\u9fffa-zA-Z0-9_]+)/);
      if (hashMatch) {
        finalMood = hashMatch[1];
        finalContent = finalContent.replace(hashMatch[0], '').trim();
      }
      await momentsApi.create({
        content: finalContent,
        mood: finalMood,
        location,
        source,
        images: images.length > 0 ? images : [],
        visibility: 'public',
      });
      toast.success('发布成功');
      setContent(''); setMood(''); setLocation(''); setImages([]);
      setShowComposer(false);
      fetchMoments();
    } catch {
      toast.error('发布失败');
    } finally {
      setSubmitting(false);
    }
  };

  // 真 <form> 的 submit 事件：回车提交与点「发布」按钮走同一条路。
  // 提交按钮是 type="submit"，点击时浏览器也会触发这个事件 ——
  // 按钮上不再挂 onClick，避免一次点击跑两遍。
  const handleComposerFormSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handlePublish();
  };

  // textarea 里按回车直接发布（Shift+回车 换行）；中文输入法组字途中不误触。
  // 走的是同一个 submit 事件，所以回车与点击只有一条发布路径。
  const handleComposerKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    const native = event.nativeEvent as KeyboardEvent;
    if (native.isComposing || native.keyCode === 229) return;
    event.preventDefault();
    const form = composerFormRef.current;
    if (!form) return;
    if (typeof form.requestSubmit === 'function') form.requestSubmit();
    else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  };

  const handleMomentLike = useCallback(async (event: React.MouseEvent<HTMLButtonElement>, moment: any) => {
    event.stopPropagation();
    const id = Number(moment.id);
    if (!Number.isInteger(id) || likingIdsRef.current.includes(id)) return;
    setLikingIds((ids) => [...ids, id]);
    try {
      const response: any = await momentsApi.toggleLike(id);
      const result = response?.data || response;
      const update = (items: any[]) => items.map((item) => item.id === id
        ? { ...item, liked: Boolean(result.liked), like_count: Number(result.like_count || 0) }
        : item);
      setMoments(update);
      if (momentsPageCache) momentsPageCache = { ...momentsPageCache, moments: update(momentsPageCache.moments) };
    } catch {
      toast.error('点赞失败，请稍后再试');
    } finally {
      setLikingIds((ids) => ids.filter((value) => value !== id));
    }
  }, []);

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      for (let i = 0; i < files.length; i++) {
        const r: any = await mediaApi.upload(files[i], 'moments');
        const url = r.url || r.data?.url;
        if (url) setImages(prev => [...prev, url]);
      }
    } catch {
      toast.error('图片上传失败');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const removeImage = (idx: number) => {
    setImages(prev => prev.filter((_, i) => i !== idx));
  };

  const openComposer = () => {
    setShowComposer(true);
    setTimeout(() => textareaRef.current?.focus(), 100);
  };

  const handleGetLocation = () => {
    if (!navigator.geolocation) { toast.error('浏览器不支持定位'); return; }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords;
        try {
          const res: any = await geoApi.reverse(latitude, longitude);
          const data = res?.data || res || {};
          const resolved = String(data.location || data.city || data.region || data.country || '').trim();
          if (resolved) {
            setLocation(resolved);
          } else {
            toast.error('未能识别城市，请手动填写位置');
          }
        } catch {
          toast.error('位置反查失败，请手动填写位置');
        }
        setLocating(false);
      },
      () => { toast.error('获取位置失败'); setLocating(false); },
      { timeout: 10000 }
    );
  };

  const openLightbox = useCallback((imgs: string[], index: number, originRect: DOMRect | null) => {
    // Honour Settings → 图片处理 → 启用灯箱; ImageEffects.tsx writes
    // data-img-lightbox on <html> so we can early-return when admin
    // has the toggle off.
    if (document.documentElement.dataset.imgLightbox === '0') return;
    const list = imgs.map((src) => ({ src, alt: '' }));
    setLightbox({ list, index, originRect });
  }, []);

  // 点标签徽章 → 按该标签筛选（点同一个标签取消筛选）
  const handleTagClick = useCallback((event: React.MouseEvent, tag: string) => {
    event.stopPropagation();
    setFilterTag((prev) => prev === tag ? null : tag);
  }, []);

  // 筛选后的列表：只有筛选条件或数据变了才重算
  const filteredMoments = useMemo(() => {
    let list = filterTag ? moments.filter(m => m.mood === filterTag) : [...moments];
    if (filterYear !== null) {
      list = list.filter(m => {
        const parts = datePartsInTimeZone(m.created_at, timeZone);
        if (parts.year !== filterYear) return false;
        if (filterMonth !== null && parts.month - 1 !== filterMonth) return false;
        return true;
      });
    }
    return list;
  }, [moments, filterTag, filterYear, filterMonth, timeZone]);

  // 散落布局的坐标与容器高度：只跟列表和列数有关
  const { positions, height: containerH } = useMemo(
    () => getMomentPositions(filteredMoments, cols),
    [filteredMoments, cols],
  );
  // 容器宽度随列数收口，少几列时不留大片右侧空白：cols*250 + (cols-1)*35 + 50 噪声余量
  const containerW = cols * 250 + (cols - 1) * 35 + 50;

  const handleCardClick = useCallback((e: React.MouseEvent, i: number) => {
    e.stopPropagation();
    if (activeCardRef.current === i) return; // already active, do nothing (no navigation for moments)
    const newZ = topZRef.current + 1;
    setTopZ(newZ);
    setCardZs(prev => ({ ...prev, [i]: newZ }));
    setActiveCard(i);
  }, []);

  // 鼠标进入时把这张卡升到最顶，离开后保留升过的 z（用户视线扫到哪张
  // 就看清哪张），避免散落布局里的图片或长文字视觉上被相邻卡片压住。
  const handleCardHover = useCallback((i: number) => {
    if ((cardZsRef.current[i] || 0) >= topZRef.current) return;
    const newZ = topZRef.current + 1;
    setTopZ(newZ);
    setCardZs(prev => ({ ...prev, [i]: newZ }));
  }, []);

  return (
    <div
      className="moments-page"
      onClick={() => setActiveCard(null)}
      style={{
        minHeight: 'calc(100vh - 200px)',
        position: 'relative',
      }}
    >
      <PageTitle
        title="说说"
        icon="fa-sharp fa-light fa-comment-dots"
        className={theme.name === 'ShanYing' ? 'sy-moments-title' : ''}
        meta={<><strong>{moments.length}</strong> {theme.name === 'ShanYing' ? '条' : '条说说'}</>}
      />

      {theme.name === 'ShanYing' && (
        <section className="sy-moments-overview" aria-label="说说发布概览">
          <p>不必写成一篇文章，也值得留在这里。</p>
          <ShanYingRecentHeatmap data={momentHeatmap} days={90} timeZone={timeZone} label="说说" unit="条" />
        </section>
      )}

      <div style={{ padding: theme.name === 'ShanYing' ? '24px 0 120px' : isMobile ? '24px 16px 120px' : '32px 32px 120px' }}>
      {loading ? (
        <div style={{ textAlign: 'center', padding: '80px 0' }}>
          <p style={{ fontSize: '13px', color: 'var(--community-muted, #999)' }}>加载中…</p>
        </div>
      ) : moments.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '80px 0' }}>
          <p style={{ fontSize: '15px', color: 'var(--community-muted, #999)' }}>暂无说说</p>
        </div>
      ) : (
        <>
          {/* Filter bar */}
          {filterTag && (
            <div style={{ textAlign: 'center', marginBottom: '32px' }}>
              <span style={{ fontSize: '13px', color: 'var(--community-muted, var(--color-text-dim, #999))' }}>筛选：</span>
              <button
                onClick={() => setFilterTag(null)}
                style={{
                  padding: '4px 14px', borderRadius: '14px', fontSize: '12px', fontWeight: 600,
                  background: getTagColor(filterTag).bg, color: '#fff',
                  border: 'none', cursor: 'pointer', marginLeft: '6px',
                }}
              >
                {filterTag} &times;
              </button>
            </div>
          )}

          {isMobile ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', maxWidth: '500px', margin: '0 auto' }}>
              {filteredMoments.map((m: any, i: number) => (
                <div key={m.id}>
                  <MomentCard
                    moment={m}
                    index={i}
                    scattered={false}
                    isActive={activeCard === i}
                    liking={likingIds.includes(Number(m.id))}
                    commentsOpen={openComments.has(Number(m.id))}
                    commentsLoading={commentLoadingIds.includes(Number(m.id))}
                    comments={commentsCache[Number(m.id)] || NO_COMMENTS}
                    onTagClick={handleTagClick}
                    onLike={handleMomentLike}
                    onToggleComments={toggleMomentComments}
                    onOpenComment={openCommentModal}
                    onOpenLightbox={openLightbox}
                  />
                </div>
              ))}
            </div>
          ) : (
            <div
              onClick={() => setActiveCard(null)}
              style={{ position: 'relative', isolation: 'isolate', maxWidth: `${containerW}px`, margin: '0 auto', height: containerH }}
            >
              {filteredMoments.map((m: any, i: number) => {
                const pos = positions[i];
                const isActive = activeCard === i;
                const z = cardZs[i] || (filteredMoments.length - i);
                return (
                  <div
                    key={m.id}
                    onClick={(e) => handleCardClick(e, i)}
                    onMouseEnter={() => handleCardHover(i)}
                    style={{
                      position: 'absolute',
                      left: pos.x + 30,
                      top: pos.y + 10,
                      width: '250px',
                      transform: `rotate(${isActive ? 0 : pos.rotation}deg) scale(${isActive ? 1.03 : 1})`,
                      zIndex: z,
                      cursor: 'default',
                      transition: 'transform 0.25s ease, box-shadow 0.25s ease',
                    }}
                  >
                    <MomentCard
                      moment={m}
                      index={i}
                      scattered
                      isActive={isActive}
                      liking={likingIds.includes(Number(m.id))}
                      commentsOpen={openComments.has(Number(m.id))}
                      commentsLoading={commentLoadingIds.includes(Number(m.id))}
                      comments={commentsCache[Number(m.id)] || NO_COMMENTS}
                      onTagClick={handleTagClick}
                      onLike={handleMomentLike}
                      onToggleComments={toggleMomentComments}
                      onOpenComment={openCommentModal}
                      onOpenLightbox={openLightbox}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
      </div>

      {/* ==================== Floating Bottom Toolbar ====================
          bottom 叠了安全区：viewport meta 开了 viewport-fit=cover 之后，
          env(safe-area-inset-bottom) 才是 iPhone 底部指示条的真实高度，
          不叠的话底栏会被系统指示条压住、点不到最下面那排按钮。
          toolbarLift（footer 避让上移量）照旧加在同一个 calc 里。 */}
      <div style={{
        position: 'fixed',
        bottom: `calc(32px + ${toolbarLift}px + env(safe-area-inset-bottom, 0px))`,
        left: '50%', transform: 'translateX(-50%)', zIndex: 1000, transition: 'bottom 0.18s ease-out',
      }}>
        <div className="moments-toolbar" style={{
          display: 'flex', alignItems: 'center', gap: '8px', height: '54px',
          background: 'var(--community-glass, rgba(255,255,255,0.88))', backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)',
          border: '1px solid var(--community-border, rgba(0,0,0,0.08))', borderRadius: '27px', padding: '0 12px',
          boxShadow: '0 10px 40px rgba(0,0,0,0.08)',
        }}>
          {/* 标题 — 点击恢复全部 */}
          <div style={{ display: 'flex', alignItems: 'center', padding: '0 16px' }}>
            <button
              onClick={() => { setFilterTag(null); setFilterYear(null); setFilterMonth(null); setShowCalendar(false); setShowTagPanel(false); }}
              style={{ position: 'relative', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
            >
              <span className="moments-toolbar-title" style={{ fontSize: '12px', fontWeight: 600, color: 'var(--community-text, #1a1a1a)' }}>说说</span>
              <span style={{ position: 'absolute', left: '50%', transform: 'translateX(-50%)', bottom: '-8px', width: '4px', height: '4px', borderRadius: '50%', background: '#4a9e8e' }} />
            </button>
          </div>
          <div style={{ width: '1px', height: '24px', background: 'var(--community-border, #e2dfd8)' }} />
          {/* 按钮组 */}
          <div style={{ display: 'flex', alignItems: 'center', padding: '0 4px', gap: '2px', position: 'relative' }}>
            {/* 日历筛选 */}
            <div style={{ position: 'relative' }} ref={calendarRef}>
              <button
                onClick={() => setShowCalendar(!showCalendar)}
                title="按时间筛选"
                style={{
                  width: '36px', height: '36px', display: 'flex', alignItems: 'center', justifyContent: 'center',
                  borderRadius: '50%', border: 'none', cursor: 'pointer',
                  background: (filterYear !== null || showCalendar) ? 'var(--community-active, rgba(0,82,217,0.08))' : 'transparent',
                  color: (filterYear !== null || showCalendar) ? 'var(--color-primary, #0052D9)' : 'var(--community-muted, #7a7670)', transition: 'background 0.2s',
                }}
                onMouseEnter={e => { if (filterYear === null && !showCalendar) e.currentTarget.style.background = 'var(--community-hover, rgba(0,0,0,0.05))'; }}
                onMouseLeave={e => { if (filterYear === null && !showCalendar) e.currentTarget.style.background = 'transparent'; }}
              >
                <i className="fa-regular fa-calendar" style={{ fontSize: '16px' }} />
              </button>
              {/* 日历面板 */}
              {showCalendar && (() => {
                // 从 moments 数据中提取可用的年月
                const yearMonths = new Map<number, Set<number>>();
                moments.forEach(m => {
                  const parts = datePartsInTimeZone(m.created_at, timeZone);
                  const y = parts.year;
                  if (!yearMonths.has(y)) yearMonths.set(y, new Set());
                  yearMonths.get(y)!.add(parts.month - 1);
                });
                const years = Array.from(yearMonths.keys()).sort((a, b) => b - a);
                const monthNames = ['1月','2月','3月','4月','5月','6月','7月','8月','9月','10月','11月','12月'];

                return (
                  <div className="moments-popover" style={{
                    position: 'absolute', bottom: '48px', left: '50%', transform: 'translateX(-50%)',
                    background: 'var(--community-surface, #fff)', border: '1px solid var(--community-border, #e5e5e5)', borderRadius: '8px',
                    boxShadow: '0 8px 32px rgba(0,0,0,0.12)', padding: '12px', minWidth: '220px',
                  }}>
                    {/* 清除筛选 */}
                    {filterYear !== null && (
                      <button
                        onClick={() => { setFilterYear(null); setFilterMonth(null); setShowCalendar(false); }}
                        style={{
                          width: '100%', padding: '6px 0', marginBottom: '8px', fontSize: '12px',
                          color: 'var(--color-primary, #0052D9)', background: 'none', border: 'none', cursor: 'pointer',
                          borderBottom: '1px solid var(--community-border, #f0f0f0)',
                        }}
                      >
                        <i className="fa-regular fa-xmark" style={{ marginRight: '4px' }} />
                        清除筛选
                      </button>
                    )}
                    {years.map(year => (
                      <div key={year} style={{ marginBottom: '8px' }}>
                        <button
                          className={`moments-year-btn${filterYear === year ? ' is-active' : ''}`}
                          onClick={() => { setFilterYear(year); setFilterMonth(null); setShowCalendar(false); }}
                          style={{
                            fontSize: '13px', fontWeight: 600, color: filterYear === year ? 'var(--color-primary, #0052D9)' : 'var(--community-text, #1a1a1a)',
                            background: 'none', border: 'none', cursor: 'pointer', padding: '4px 0', width: '100%', textAlign: 'left',
                          }}
                        >
                          {year} 年
                        </button>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginTop: '4px' }}>
                          {Array.from(yearMonths.get(year)!).sort((a, b) => a - b).map(month => (
                            <button
                              key={month}
                              className={`moments-month-chip${filterYear === year && filterMonth === month ? ' is-active' : ''}`}
                              onClick={() => { setFilterYear(year); setFilterMonth(month); setShowCalendar(false); }}
                              style={{
                                padding: '3px 8px', fontSize: '11px', borderRadius: '4px',
                                border: filterYear === year && filterMonth === month ? '1px solid var(--color-primary, #0052D9)' : '1px solid var(--community-border, #e5e5e5)',
                                background: filterYear === year && filterMonth === month ? 'var(--color-primary, #0052D9)' : 'var(--community-soft, #fafafa)',
                                color: filterYear === year && filterMonth === month ? 'var(--community-on-accent, #fff)' : 'var(--community-text, #666)',
                                cursor: 'pointer', transition: 'all 0.15s',
                              }}
                            >
                              {monthNames[month]}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                    {years.length === 0 && (
                      <p style={{ fontSize: '12px', color: 'var(--community-muted, #999)', textAlign: 'center', padding: '8px 0' }}>暂无数据</p>
                    )}
                  </div>
                );
              })()}
            </div>
            {/* 标签筛选 # */}
            <div style={{ position: 'relative' }} ref={tagPanelRef}>
              <button
                onClick={() => { setShowTagPanel(!showTagPanel); setShowCalendar(false); }}
                title="按标签筛选"
                style={{
                  width: '36px', height: '36px', display: 'flex', alignItems: 'center', justifyContent: 'center',
                  borderRadius: '50%', border: 'none', cursor: 'pointer',
                  background: (filterTag || showTagPanel) ? 'var(--community-active, rgba(0,82,217,0.08))' : 'transparent',
                  color: (filterTag || showTagPanel) ? 'var(--color-primary, #0052D9)' : 'var(--community-muted, #7a7670)', transition: 'background 0.2s',
                  fontSize: '16px', fontWeight: 700,
                }}
                onMouseEnter={e => { if (!filterTag && !showTagPanel) e.currentTarget.style.background = 'var(--community-hover, rgba(0,0,0,0.05))'; }}
                onMouseLeave={e => { if (!filterTag && !showTagPanel) e.currentTarget.style.background = 'transparent'; }}
              >
                #
              </button>
              {showTagPanel && (() => {
                // 从 moments 数据中提取所有标签及数量
                const tagCounts = new Map<string, number>();
                moments.forEach(m => {
                  if (m.mood) tagCounts.set(m.mood, (tagCounts.get(m.mood) || 0) + 1);
                });
                const allTags = Array.from(tagCounts.entries()).sort((a, b) => b[1] - a[1]);

                return (
                  <div className="moments-popover" style={{
                    position: 'absolute', bottom: '48px', left: '50%', transform: 'translateX(-50%)',
                    background: 'var(--community-surface, #fff)', border: '1px solid var(--community-border, #e5e5e5)', borderRadius: '8px',
                    boxShadow: '0 8px 32px rgba(0,0,0,0.12)', padding: '12px', minWidth: '180px',
                  }}>
                    {filterTag && (
                      <button
                        onClick={() => { setFilterTag(null); setShowTagPanel(false); }}
                        style={{
                          width: '100%', padding: '6px 0', marginBottom: '8px', fontSize: '12px',
                          color: 'var(--color-primary, #0052D9)', background: 'none', border: 'none', cursor: 'pointer',
                          borderBottom: '1px solid var(--community-border, #f0f0f0)',
                        }}
                      >
                        <i className="fa-regular fa-xmark" style={{ marginRight: '4px' }} />
                        清除筛选
                      </button>
                    )}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                      {allTags.map(([tag, count]) => {
                        const tc = getTagColor(tag);
                        const isActive = filterTag === tag;
                        return (
                          <button
                            key={tag}
                            className={`moments-tag-chip${isActive ? ' is-active' : ''}`}
                            onClick={() => { setFilterTag(isActive ? null : tag); setShowTagPanel(false); }}
                            style={{
                              padding: '4px 10px', fontSize: '12px', borderRadius: '4px',
                              border: isActive ? `1px solid ${tc.bg}` : '1px solid var(--community-border, #e5e5e5)',
                              background: isActive ? tc.bg : 'var(--community-soft, #fafafa)',
                              color: isActive ? '#fff' : 'var(--community-text, #555)',
                              cursor: 'pointer', transition: 'all 0.15s',
                              display: 'flex', alignItems: 'center', gap: '4px',
                            }}
                          >
                            #{tag} <span style={{ fontSize: '10px', opacity: 0.7 }}>{count}</span>
                          </button>
                        );
                      })}
                    </div>
                    {allTags.length === 0 && (
                      <p style={{ fontSize: '12px', color: 'var(--community-muted, #999)', textAlign: 'center', padding: '8px 0' }}>暂无标签</p>
                    )}
                  </div>
                );
              })()}
            </div>
            {/* 发布（仅管理员） */}
            {isAdmin && (
              <button onClick={openComposer} title="发布说说" style={{ width: '36px', height: '36px', display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '50%', border: 'none', cursor: 'pointer', background: 'transparent', color: 'var(--community-muted, #7a7670)', transition: 'background 0.2s' }}
                onMouseEnter={e => (e.currentTarget.style.background = 'var(--community-hover, rgba(0,0,0,0.05))')}
                onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
              >
                <i className="fa-regular fa-plus" style={{ fontSize: '18px' }} />
              </button>
            )}
            {/* 管理后台 */}
            {isAdmin && (
              <a href="/admin/moments" title="管理说说" style={{ width: '36px', height: '36px', display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '50%', border: 'none', cursor: 'pointer', background: 'transparent', color: 'var(--community-muted, #7a7670)', textDecoration: 'none', transition: 'background 0.2s' }}
                onMouseEnter={e => (e.currentTarget.style.background = 'var(--community-hover, rgba(0,0,0,0.05))')}
                onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
              ><i className="fa-regular fa-gear" style={{ fontSize: '18px' }} /></a>
            )}
          </div>
          <div style={{ width: '1px', height: '24px', background: 'var(--community-border, #e2dfd8)' }} />
          {/* 数量 */}
          <div style={{ padding: '0 12px', fontSize: '11px', color: 'var(--community-muted, #999)' }}>
            {filterYear !== null ? (
              <span style={{ color: 'var(--color-primary, #0052D9)', fontWeight: 500 }}>{filterYear}{filterMonth !== null ? `·${filterMonth + 1}月` : ''}</span>
            ) : (
              <span>{moments.length} 条</span>
            )}
          </div>
        </div>
      </div>

      {/* ==================== Composer Modal ==================== */}
      {showComposer && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 2000, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.15)', backdropFilter: 'blur(4px)' }}
          onClick={(e) => { if (e.target === e.currentTarget) setShowComposer(false); }}
        >
          <div
            ref={composerRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="moments-composer-title"
            tabIndex={-1}
            className="moments-composer"
            style={{ width: '520px', maxWidth: '90vw', background: 'var(--community-surface, #fff)', borderRadius: '12px', boxShadow: '0 20px 60px rgba(0,0,0,0.12)', position: 'relative', overflow: 'hidden' }}
          >
            {/* Badge */}
            <div className={`moments-composer-badge${mood ? '' : ' is-default'}`} style={{
              position: 'absolute', top: '-1px', right: '24px',
              background: mood ? getTagColor(mood).bg : '#4a9e8e', color: '#fff',
              fontSize: '11px', fontWeight: 600, padding: '6px 14px',
              borderRadius: '0 0 8px 8px', letterSpacing: '0.08em',
              boxShadow: '0 2px 6px rgba(0,0,0,0.12)', transition: 'background 0.2s',
            }}>
              {mood || '新故事'}
            </div>

            <div style={{ padding: '28px' }}>
              {/* Header */}
              <div style={{ marginBottom: '20px' }}>
                <span id="moments-composer-title" style={{ fontSize: '14px', color: 'var(--community-muted, #9e9a93)' }}>写点什么？</span>
              </div>

              {/* 输入区整体是一个真 <form>：回车提交与点「发布」按钮同一条路 */}
              <form onSubmit={handleComposerFormSubmit} ref={composerFormRef}>
              {/* Tags */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '20px' }}>
                {tags.map(tag => (
                  <button key={tag} type="button" onClick={() => setMood(mood === tag ? '' : tag)} style={{
                    padding: '5px 14px', borderRadius: '16px', fontSize: '12px',
                    border: `1px solid ${mood === tag ? getTagColor(tag).bg : 'var(--community-border, #e2dfd8)'}`,
                    color: mood === tag ? getTagColor(tag).bg : 'var(--community-muted, #7a7670)',
                    background: mood === tag ? `${getTagColor(tag).bg}0F` : 'transparent',
                    cursor: 'pointer', transition: 'all 0.2s',
                  }}>{tag}</button>
                ))}
              </div>

              {/* Textarea */}
              <textarea ref={textareaRef} value={content} onChange={e => setContent(e.target.value)} onKeyDown={handleComposerKeyDown} placeholder="请输入你的想法…"
                style={{ width: '100%', minHeight: '140px', border: 'none', outline: 'none', fontSize: '14px', lineHeight: 1.8, color: 'var(--community-text, #2b2a28)', resize: 'vertical', fontFamily: 'inherit', background: 'transparent' }}
              />

              {/* Image previews */}
              {images.length > 0 && (
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '12px' }}>
                  {images.map((url, idx) => (
                    <div key={idx} style={{ position: 'relative', width: '72px', height: '72px', borderRadius: '6px', overflow: 'hidden' }}>
                      <img src={url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      <button type="button" onClick={() => removeImage(idx)} style={{
                        position: 'absolute', top: '2px', right: '2px',
                        width: '18px', height: '18px', borderRadius: '50%',
                        background: 'rgba(0,0,0,0.5)', color: '#fff', border: 'none',
                        cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                        fontSize: '12px', lineHeight: 1,
                      }}>
                        <i className="fa-solid fa-xmark" style={{ fontSize: '10px' }} />
                      </button>
                    </div>
                  ))}
                  {uploading && (
                    <div style={{ width: '72px', height: '72px', borderRadius: '6px', background: 'var(--community-soft, #f5f4f1)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <span style={{ fontSize: '11px', color: 'var(--community-muted, #9e9a93)' }}>上传中</span>
                    </div>
                  )}
                </div>
              )}

              {/* Footer */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '16px', paddingTop: '16px', borderTop: '1px solid var(--community-border, #f0ede8)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  {/* Image upload button */}
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploading}
                    style={{
                      display: 'flex', alignItems: 'center', gap: '4px',
                      padding: '4px 10px', borderRadius: '12px', fontSize: '12px',
                      background: 'transparent', color: images.length > 0 ? '#4a9e8e' : 'var(--community-muted, #b8b4ad)',
                      border: '1px solid var(--community-border, #e2dfd8)', cursor: uploading ? 'wait' : 'pointer',
                      transition: 'all 0.2s',
                    }}
                  >
                    <i className="fa-regular fa-image" style={{ fontSize: '12px' }} />
                    <span>{uploading ? '上传中…' : images.length > 0 ? `${images.length} 张图片` : '添加图片'}</span>
                  </button>
                  <input ref={fileInputRef} type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={handleImageUpload} />

                  {/* Location button */}
                  {location ? (
                    <button type="button" onClick={() => setLocation('')} style={{
                      display: 'flex', alignItems: 'center', gap: '4px',
                      padding: '4px 10px', borderRadius: '12px', fontSize: '12px',
                      background: 'rgba(74,158,142,0.08)', color: '#4a9e8e',
                      border: '1px solid rgba(74,158,142,0.2)', cursor: 'pointer',
                    }}>
                      <i className="fa-regular fa-location-dot" style={{ fontSize: '12px' }} /><span>{location}</span><span style={{ marginLeft: '2px', opacity: 0.6 }}>&times;</span>
                    </button>
                  ) : (
                    <button type="button" onClick={handleGetLocation} disabled={locating} style={{
                      display: 'flex', alignItems: 'center', gap: '4px',
                      padding: '4px 10px', borderRadius: '12px', fontSize: '12px',
                      background: 'transparent', color: 'var(--community-muted, #b8b4ad)', border: '1px solid var(--community-border, #e2dfd8)',
                      cursor: locating ? 'wait' : 'pointer',
                    }}>
                      <i className="fa-regular fa-location-dot" style={{ fontSize: '12px' }} /><span>{locating ? '定位中…' : '选择位置'}</span>
                    </button>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <button type="button" onClick={() => setShowComposer(false)} style={{ fontSize: '12px', color: 'var(--community-muted, #b8b4ad)', background: 'none', border: 'none', cursor: 'pointer' }}>
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className={`moments-composer-submit${mood ? '' : ' is-default'}`}
                    style={{
                      padding: '6px 20px', borderRadius: '16px', fontSize: '12px', fontWeight: 600,
                      background: mood ? getTagColor(mood).bg : '#4a9e8e', color: '#fff',
                      border: 'none', cursor: submitting ? 'wait' : 'pointer',
                      opacity: submitting ? 0.6 : 1, transition: 'all 0.2s',
                      boxShadow: '0 2px 8px rgba(0,0,0,0.1)',
                    }}
                  >
                    {submitting ? '发布中…' : '↵ 发布'}
                  </button>
                </div>
              </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* ==================== Lightbox ====================
          全站共享 <Lightbox> 组件 —— FLIP 缩放（从被点缩略图位置放大
          / 飞回）+ 键盘导航 + 滚动锁定 + UI 工具栏 + 加载指示 ……
          全部由组件负责。说说 / 文章正文用同一份代码同一种体感。 */}
      {commentModal !== null && (
        <div
          onClick={closeCommentModal}
          style={{ position: 'fixed', inset: 0, zIndex: 3000, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}
        >
          <div
            ref={commentModalRef}
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="评论说说"
            tabIndex={-1}
            style={{ width: 'min(440px, 100%)', background: 'var(--community-surface, #fff)', borderRadius: '14px', boxShadow: '0 24px 80px rgba(0,0,0,0.3)', padding: '22px 24px 20px', maxHeight: '86vh', overflowY: 'auto' }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' }}>
              <strong style={{ fontSize: '15px', color: 'var(--community-text, #2b2a28)' }}>
                {replyTarget ? `回复 @${replyTarget.author_name}` : '评论说说'}
              </strong>
              <button type="button" onClick={closeCommentModal} aria-label="关闭" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--community-muted, #9e9a93)', fontSize: '16px', padding: '2px 6px' }}>
                <i className="fa-regular fa-xmark" aria-hidden="true" />
              </button>
            </div>
            {/* 被回复的那条：昵称同样可点（填了网站的访客走 /go 确认页） */}
            {replyTarget && (
              <MomentReplyCard target={replyTarget} onCancel={() => setReplyTarget(null)} />
            )}
            <form onSubmit={handleCommentFormSubmit}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '10px' }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11px', color: 'var(--community-muted, #7a7670)' }}>
                昵称 *
                <input value={commentForm.author_name} maxLength={30} onChange={(e) => setCommentForm((f) => ({ ...f, author_name: e.target.value }))} placeholder="怎么称呼你" aria-label="昵称" style={{ padding: '8px 10px', fontSize: '13px', border: '1px solid var(--community-border, #dedad4)', borderRadius: '8px', background: 'var(--community-soft, #faf9f6)', color: 'var(--community-text, #2b2a28)', font: 'inherit', outline: 'none' }} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11px', color: 'var(--community-muted, #7a7670)' }}>
                邮箱（不公开）
                <input value={commentForm.author_email} maxLength={100} onChange={(e) => setCommentForm((f) => ({ ...f, author_email: e.target.value }))} placeholder="选填" aria-label="邮箱（不公开）" style={{ padding: '8px 10px', fontSize: '13px', border: '1px solid var(--community-border, #dedad4)', borderRadius: '8px', background: 'var(--community-soft, #faf9f6)', color: 'var(--community-text, #2b2a28)', font: 'inherit', outline: 'none' }} />
              </label>
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11px', color: 'var(--community-muted, #7a7670)', marginBottom: '10px' }}>
              网站
              <input value={commentForm.author_url} maxLength={200} onChange={(e) => setCommentForm((f) => ({ ...f, author_url: e.target.value }))} placeholder="https://（选填）" aria-label="网站" style={{ padding: '8px 10px', fontSize: '13px', border: '1px solid var(--community-border, #dedad4)', borderRadius: '8px', background: 'var(--community-soft, #faf9f6)', color: 'var(--community-text, #2b2a28)', font: 'inherit', outline: 'none' }} />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11px', color: 'var(--community-muted, #7a7670)', marginBottom: '6px' }}>
              评论 *
              <textarea value={commentForm.content} maxLength={1000} rows={4} onChange={(e) => setCommentForm((f) => ({ ...f, content: e.target.value }))} placeholder={replyTarget ? `回复 @${replyTarget.author_name}…` : '理性讨论，友善交流…'} style={{ padding: '8px 10px', fontSize: '13px', lineHeight: 1.7, border: '1px solid var(--community-border, #dedad4)', borderRadius: '8px', background: 'var(--community-soft, #faf9f6)', color: 'var(--community-text, #2b2a28)', font: 'inherit', outline: 'none', resize: 'vertical' }} />
            </label>
            {commentFormError && <p style={{ margin: '0 0 8px', fontSize: '12px', color: '#d94f66' }}>{commentFormError}</p>}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', marginBottom: '10px' }}>
              <CommentCaptcha
                key={commentCaptchaVersion}
                onVerified={setCommentCaptcha}
                onReset={() => setCommentCaptcha(null)}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button type="button" onClick={closeCommentModal} style={{ padding: '7px 16px', fontSize: '12px', border: '1px solid var(--community-border, #dedad4)', borderRadius: '999px', background: 'transparent', color: 'var(--community-muted, #7a7670)', cursor: 'pointer', font: 'inherit' }}>取消</button>
              <button type="submit" disabled={commentSubmitting} style={{ padding: '7px 18px', fontSize: '12px', fontWeight: 600, border: 'none', borderRadius: '999px', background: '#4a9e8e', color: '#fff', cursor: commentSubmitting ? 'wait' : 'pointer', font: 'inherit', opacity: commentSubmitting ? 0.6 : 1 }}>
                {commentSubmitting ? '发布中…' : (replyTarget ? '发表回复' : '发表评论')}
              </button>
            </div>
            </div>
            </form>
          </div>
        </div>
      )}

      {lightbox && (
        <Lightbox
          list={lightbox.list}
          index={lightbox.index}
          originRect={lightbox.originRect}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
  );
}
