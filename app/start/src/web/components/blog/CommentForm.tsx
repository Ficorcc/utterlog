'use client';

import { useState, useEffect, useRef } from 'react';
import api from '@/lib/api';
import { useAuthStore } from '@/lib/store';
import { getVisitorId } from '@/lib/fingerprint';
import toast from 'react-hot-toast';
import emojiPack from '@/public/emoji/bilibili/pack-bilibili.json';
import CommentCaptcha from './CommentCaptcha';
import { useThemeContext } from '@/lib/theme-context';
import CommentAvatar from '@/components/CommentAvatar';
import { avatarCandidatesForEmail } from '@/lib/avatar';
import LoadingSpinner from './LoadingSpinner';


function getGreeting(timeZone?: string): string {
  // hour of day 按 site_timezone 取 —— 否则跨时区访客（"+8 站长 / 美西
  // 访客"）显示的"早上好/晚上好"会跟站点其他时间口径错位。
  let h = 0;
  try {
    if (timeZone) {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone, hour: 'numeric', hourCycle: 'h23',
      }).formatToParts(new Date());
      h = parseInt(parts.find(p => p.type === 'hour')?.value || '0', 10);
    } else {
      h = new Date().getHours();
    }
  } catch {
    h = new Date().getHours();
  }
  if (h < 6) return '夜深了';
  if (h < 12) return '早上好';
  if (h < 14) return '中午好';
  if (h < 18) return '下午好';
  return '晚上好';
}

interface CommentFormProps {
  postId: number;
  parentId?: number;
  onSuccess?: (commentId?: number) => void;
  onCancel?: () => void;
  compact?: boolean;
  /**
   * 这条表单里用户写下的东西叫什么 —— 文章评论区叫「评论」，留言板叫「留言」。
   * 表单标题（发表评论 / 发表留言）、输入框占位、提交按钮（提交评论 / 提交留言）
   * 三处文案都跟着它走。
   */
  noun?: string;
}

export default function CommentForm({ postId, parentId, onSuccess, onCancel, compact, noun = '评论' }: CommentFormProps) {
  const { user, accessToken, logout } = useAuthStore();
  const { timeZone } = useThemeContext();
  // 前台 localStorage 与后台 SPA 的令牌刻意分开存；后台登录后靠 HttpOnly
  // 短令牌 cookie 让服务端与评论表单识别管理员（WB-109）。
  const [publicAdmin, setPublicAdmin] = useState<{ username: string; email: string; nickname: string; avatar?: string } | null>(null);
  const hasLocalAdmin = !!accessToken && !!user;
  const isAdmin = hasLocalAdmin || !!publicAdmin;
  const adminAvatar = user?.avatar || publicAdmin?.avatar || '';
  const adminName = (hasLocalAdmin ? (user?.nickname || user?.username) : (publicAdmin?.nickname || publicAdmin?.username)) || '';

  useEffect(() => {
    api.get('/auth/public-session').then((r: any) => {
      const data = r.data || r;
      if (data?.is_admin && data.user) setPublicAdmin(data.user);
    }).catch(() => {});
  }, []);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [url, setUrl] = useState('');
  const [content, setContent] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [passportIdentity, setPassportIdentity] = useState<any>(null);
  const [showEmoji, setShowEmoji] = useState(false);
  const [editing, setEditing] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const emojiRef = useRef<HTMLDivElement>(null);
  // 身份框（非受控）：值由浏览器自动填充决定，React 不覆盖
  const nameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  // 身份框重挂载计数：「退出」/「注销」后靠它把非受控输入框里残留的值清空
  const [fieldsEpoch, setFieldsEpoch] = useState(0);
  const [captchaResult, setCaptchaResult] = useState<{ challenge: string; nonce: string; captcha_id?: string; captcha_code?: string } | null>(null);
  const [captchaVersion, setCaptchaVersion] = useState(0);

  useEffect(() => {
    if (!showEmoji) return;
    const handler = (e: MouseEvent) => {
      if (emojiRef.current && !emojiRef.current.contains(e.target as Node)) setShowEmoji(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showEmoji]);

  const [hasCached, setHasCached] = useState(false);
  useEffect(() => {
    if (isAdmin && (user || publicAdmin)) {
      setName(adminName);
      setEmail(user?.email || publicAdmin?.email || '');
    } else {
      const saved = localStorage.getItem('comment_user');
      if (saved) {
        try {
          const d = JSON.parse(saved);
          if (d.name) setName(d.name);
          if (d.email) setEmail(d.email);
          if (d.url) setUrl(d.url);
          if (d.name && d.email) setHasCached(true);
        } catch {}
      }
    }
  }, [isAdmin, adminName, user, publicAdmin]);

  useEffect(() => {
    if (isAdmin) return;
    const existing = (window as any).__utterlogIdentity;
    if (existing?.identified) applyPassport(existing);
    function handler(e: any) { if (e.detail?.identified) applyPassport(e.detail); }
    window.addEventListener('utterlog-identity', handler);
    return () => window.removeEventListener('utterlog-identity', handler);
  }, [isAdmin]);

  function applyPassport(identity: any) {
    setPassportIdentity(identity);
    if (identity.nickname && !name) setName(identity.nickname);
    if (identity.email && !email) setEmail(identity.email);
    if (identity.site_url && !url) setUrl(identity.site_url);
  }

  /* 浏览器原生自动填充（Chrome 的「姓名 / 邮箱 / 网站」档案）有两个坑：
     1. 没有 name / autocomplete 时，Chrome 根本认不出这三个框该填什么，
        于是既不下拉建议也不填 —— 这是「表单自动填入不生效」的根因；
     2. 就算认出来了，自动填充也不一定触发 React 的 onChange。而受控输入
        （value + onChange）在 React 每次重渲染时都会把 node.value 强制写回
        state；评论框的重渲染很频繁（表情面板、验证码、头像预览），
        填进去的内容于是被清掉（实测：点一下表情按钮就被冲没了）。
     所以三个身份框改成非受控（defaultValue + ref）：DOM 里的值由浏览器说了算，
     React 不再碰它；下面这个 effect 把 DOM 的实际值同步回 state（供头像预览与
     顶部问候语使用），提交时也直接读 DOM —— 两条路都能拿到自动填充的值。 */
  useEffect(() => {
    const domName = nameRef.current?.value ?? '';
    const domEmail = emailRef.current?.value ?? '';
    const domUrl = urlRef.current?.value ?? '';
    if (domName && !name) setName(domName);
    if (domEmail && !email) setEmail(domEmail);
    if (domUrl && !url) setUrl(domUrl);
  });

  const handleLogout = () => { logout(); setHasCached(false); setName(''); setEmail(''); setUrl(''); setEditing(false); setFieldsEpoch((v) => v + 1); };
  const handleClearCache = () => { localStorage.removeItem('comment_user'); setHasCached(false); setName(''); setEmail(''); setUrl(''); setEditing(false); setFieldsEpoch((v) => v + 1); window.dispatchEvent(new CustomEvent('utterlog-comment-user')); };

  // 真 <form> 的 submit 事件：回车提交与点「提交评论」按钮走同一条路。
  // 提交按钮是 type="submit"，所以点击时浏览器也会触发这个事件 ——
  // 按钮上不再挂 onClick，避免一次点击跑两遍。
  const handleFormSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleSubmit();
  };

  const handleSubmit = async () => {
    // 身份框是非受控的（浏览器自动填充的值只在 DOM 里），提交前直接读 DOM
    const finalName = (nameRef.current?.value ?? name).trim();
    const finalEmail = (emailRef.current?.value ?? email).trim();
    const finalUrl = (urlRef.current?.value ?? url).trim();
    if (!finalName) { toast.error('请输入昵称'); return; }
    if (!finalEmail) { toast.error('请输入邮箱'); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(finalEmail)) { toast.error('邮箱格式不正确'); return; }
    if (!content.trim()) { toast.error('请输入评论内容'); return; }
    if ([...content.trim()].length < 5) { toast.error('评论内容至少 5 个字'); return; }

    setSubmitting(true);
    try {
      let clientHints = '';
      try {
        const uad = (navigator as any).userAgentData;
        if (uad?.getHighEntropyValues) {
          const h = await uad.getHighEntropyValues(['platform', 'platformVersion', 'architecture', 'fullVersionList', 'mobile']);
          let browserName = '', browserVersion = '';
          if (h.fullVersionList) {
            const real = h.fullVersionList.find((b: any) => !b.brand.startsWith('Not') && b.brand !== 'Chromium');
            if (real) { browserName = real.brand.replace('Google Chrome', 'Chrome').replace('Microsoft Edge', 'Edge'); browserVersion = real.version; }
          }
          clientHints = JSON.stringify({ platform: h.platform || '', platformVersion: h.platformVersion || '', browser: browserName, browserVersion, mobile: !!h.mobile, architecture: h.architecture || '' });
        }
      } catch {}

      const passportToken = passportIdentity?.token || (window as any).__utterlogIdentity?.token || '';
      const headers: Record<string, string> = {};
      if (passportToken) headers['X-Utterlog-Passport'] = passportToken;

      const res: any = await api.post('/comments', {
        post_id: postId, parent_id: parentId || 0,
        author: finalName, email: finalEmail, url: finalUrl || undefined,
        content: content.trim(), visitor_id: getVisitorId(), client_hints: clientHints || undefined,
        captcha_challenge: captchaResult?.challenge || '', captcha_nonce: captchaResult?.nonce || '',
        captcha_id: captchaResult?.captcha_id || '', captcha_code: captchaResult?.captcha_code || '',
      }, { headers });

      localStorage.setItem('comment_user', JSON.stringify({ name: finalName, email: finalEmail, url: finalUrl }));
      setHasCached(true);
      setEditing(false);
      // 通知悬浮条上的「评论身份」入口刷新头像与昵称
      window.dispatchEvent(new CustomEvent('utterlog-comment-user'));

      const status = res?.status || res?.data?.status;
      if (status === 'approved') {
        const toasts = ['妙笔生花，评论已上墙', '言之有物，已成功发表', '高见已收，感谢分享', '一字千金，评论发布成功', '才思敏捷，已发表成功', '留言已至，期待下次光临', '字字珠玑，感谢你的评论', '好评如潮，你的观点已发布'];
        toast.success(toasts[Math.floor(Math.random() * toasts.length)]);
      } else if (status === 'spam') {
        // 被自动过滤拦下的要说实话 —— 原来统一显示「审核通过后将显示」，
        // 被误杀的用户会一直等一条永远不会出现的评论
        toast('评论未能通过自动过滤，如有误判请通过邮件联系站长', { icon: '⚠️', duration: 6000 });
      } else {
        toast.success('评论已提交，审核通过后将显示');
      }
      setContent('');
      const newId = res?.data?.id || res?.id;
      onSuccess?.(newId);
    } catch (err: any) {
      const message = err?.response?.data?.error?.message || err?.response?.data?.message || '评论提交失败';
      toast.error(message);
    } finally {
      // Both PoW and image challenges are single-use. Mount a fresh challenge
      // after every request so a second comment on the same page never reuses it.
      if (!isAdmin) {
        setCaptchaResult(null);
        setCaptchaVersion((value) => value + 1);
      }
      setSubmitting(false);
    }
  };

// 预览「这个邮箱会显示哪个头像」：候选链与后端同序，全挂了退回昵称首字
  const [avatarPreview, setAvatarPreview] = useState<string[]>([]);
  useEffect(() => {
    const mail = email.trim();
    if (!mail) { setAvatarPreview([]); return; }
    let cancelled = false;
    avatarCandidatesForEmail(mail, 80).then((list) => { if (!cancelled) setAvatarPreview(list); }).catch(() => {});
    return () => { cancelled = true; };
  }, [email]);
  const showInfoFields = !isAdmin && !passportIdentity?.identified && (!hasCached || editing);

  // Compact mode (reply form)
  if (compact) {
    const identified = isAdmin || passportIdentity?.identified || (hasCached && !editing);
    const compactAvatarUrl = isAdmin ? adminAvatar : '';
    const compactName = isAdmin
      ? adminName
      : passportIdentity?.identified ? passportIdentity.nickname
      : name;

    const linkBtn: React.CSSProperties = { background: 'none', border: 'none', color: 'var(--color-text-sub)', cursor: 'pointer', fontSize: '12px', padding: 0 };
    const inputStyle: React.CSSProperties = { flex: 1, minWidth: 0, padding: '7px 10px', border: '1px solid var(--color-border)', background: 'var(--color-bg-card)', outline: 'none', borderRadius: 0, color: 'var(--color-text-main)', fontFamily: 'inherit' };

    return (
      <form
        onSubmit={handleFormSubmit}
        style={{ background: 'var(--color-bg-soft)', border: '1px solid var(--color-border)' }}
      >
        {/* Header bar: 发表回复 + 身份/提示 */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 12px', height: '42px', borderBottom: '1px solid var(--color-border)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <i className="fa-regular fa-reply" style={{ fontSize: '12px', color: 'var(--color-primary)' }} />
            <span style={{ fontSize: '13px', fontWeight: 600 }}>发表回复</span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: 'var(--color-text-dim)' }}>
            {identified && (
              <>
                {compactAvatarUrl || avatarPreview.length > 0 ? (
                  <CommentAvatar
                    name={compactName || name}
                    candidates={avatarPreview}
                    src={compactAvatarUrl}
                    size={22}
                    alt=""
                    shape="square"
                  />
                ) : (
                  <div style={{ width: '22px', height: '22px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--color-bg-card)', flexShrink: 0 }}>
                    <i className="fa-regular fa-user" style={{ fontSize: '11px', color: '#bbb' }} />
                  </div>
                )}
                <span style={{ fontWeight: 600, color: 'var(--color-text-main)' }}>{compactName}</span>
                {isAdmin && (
                  <span style={{ fontSize: '10px', padding: '1px 6px', background: 'var(--color-primary)', color: 'var(--color-primary-text, #fff)' }}>管理员</span>
                )}
                {!isAdmin && passportIdentity?.identified && (
                  <span style={{ fontSize: '10px', padding: '1px 6px', background: '#f3e5f5', color: '#7b1fa2', fontWeight: 500, display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                    <i className="fa-solid fa-globe" style={{ fontSize: '8px' }} /> Utterlog
                  </span>
                )}
                {!isAdmin && !passportIdentity?.identified && hasCached && !editing && (
                  <span style={{ fontSize: '10px', color: 'var(--color-text-dim)' }}>已记住</span>
                )}
                {hasLocalAdmin && (
                  <button type="button" onClick={handleLogout} style={linkBtn}>注销</button>
                )}
                {!isAdmin && hasCached && !editing && (
                  <>
                    <button type="button" onClick={() => setEditing(true)} style={linkBtn}>更换</button>
                    <span style={{ color: '#ddd' }}>|</span>
                    <button type="button" onClick={handleClearCache} style={linkBtn}>退出</button>
                  </>
                )}
              </>
            )}
            {!identified && !editing && (
              <span>必填项已用 <span style={{ color: '#e53e3e' }}>*</span> 标注</span>
            )}
            {!identified && editing && (
              <button type="button" onClick={() => setEditing(false)} style={linkBtn}>取消更换</button>
            )}
          </div>
        </div>

        {/* Body */}
        <div style={{ padding: '12px' }}>
          {/* Info fields (anonymous first-timer OR editing cached info) */}
          {showInfoFields && (
            <div style={{ display: 'flex', gap: '6px', marginBottom: '8px' }}>
              <input ref={nameRef} key={`n-${fieldsEpoch}`} className="comment-compact-input" defaultValue={name} onChange={e => setName(e.target.value)} placeholder="昵称*" name="author" autoComplete="name" autoCapitalize="off" spellCheck={false} aria-label="昵称" style={inputStyle} />
              <input ref={emailRef} key={`e-${fieldsEpoch}`} className="comment-compact-input" defaultValue={email} onChange={e => setEmail(e.target.value)} placeholder="邮箱*" type="email" name="email" autoComplete="email" autoCapitalize="off" spellCheck={false} aria-label="邮箱" style={inputStyle} />
              <input ref={urlRef} key={`u-${fieldsEpoch}`} defaultValue={url} onChange={e => setUrl(e.target.value)} placeholder="网站" name="url" autoComplete="url" autoCapitalize="off" spellCheck={false} aria-label="网站" style={inputStyle} />
            </div>
          )}

          <textarea className="comment-compact-textarea" ref={textareaRef} value={content} onChange={e => setContent(e.target.value)}
            placeholder="写下你的回复…" rows={3}
            style={{ width: '100%', padding: '10px', lineHeight: 1.6, border: '1px solid var(--color-border)', background: 'var(--color-bg-card)', outline: 'none', resize: 'vertical', color: 'var(--color-text-main)', fontFamily: 'inherit', borderRadius: 0 }} />

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginTop: '8px' }}>
            {!isAdmin && (
              <CommentCaptcha key={captchaVersion} onVerified={setCaptchaResult} onReset={() => { setCaptchaResult(null); setCaptchaVersion((value) => value + 1); }} />
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginLeft: 'auto' }}>
              {onCancel && <button type="button" onClick={onCancel} style={{ padding: '6px 14px', fontSize: '12px', border: '1px solid var(--color-border)', background: 'transparent', color: 'var(--color-text-sub)', cursor: 'pointer' }}>取消</button>}
              <button type="submit" disabled={submitting}
                style={{ padding: '6px 14px', fontSize: '12px', fontWeight: 600, border: 'none', background: 'var(--color-primary)', color: 'var(--color-primary-text, #fff)', cursor: submitting ? 'wait' : 'pointer', opacity: submitting ? 0.6 : 1 }}>
                {submitting ? '...' : '回复'}
              </button>
            </div>
          </div>
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={handleFormSubmit}>
    <div className="comment-form" style={{ border: '1px solid var(--color-border, #eee)', marginTop: '24px' }}>
      {/* Header bar */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 16px', height: '60px', borderBottom: '1px solid var(--color-border, #eee)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          {isAdmin && adminAvatar ? (
            <img src={adminAvatar} alt="" style={{ width: '32px', height: '32px', objectFit: 'cover', flexShrink: 0 }} />
          ) : avatarPreview.length > 0 ? (
            <CommentAvatar name={name} candidates={avatarPreview} size={32} alt="" shape="square" />
          ) : (
            <i className="fa-regular fa-comment-dots" style={{ fontSize: '20px', color: 'var(--color-primary, #0052D9)' }} />
          )}
          <span style={{ fontSize: '14px', fontWeight: 600 }}>发表{noun}</span>
        </div>

        {/* Right side: user state */}
        <div style={{ fontSize: '12px', color: 'var(--color-text-dim)', display: 'flex', alignItems: 'center', gap: '6px' }}>
          {isAdmin && (
            <>
              <span>以 <span style={{ color: 'var(--color-primary)', fontWeight: 600 }}>{name}</span> 的身份登录。</span>
              {hasLocalAdmin && <button type="button" onClick={handleLogout} style={{ background: 'none', border: 'none', color: 'var(--color-primary)', cursor: 'pointer', fontSize: '12px', padding: 0 }}>注销?</button>}
            </>
          )}
          {!isAdmin && hasCached && !editing && (
            <>
              <span>{getGreeting(timeZone)}，<span style={{ color: 'var(--color-primary)', fontWeight: 600 }}>{name}</span></span>
              <button type="button" onClick={() => setEditing(true)} style={{ background: 'none', border: 'none', color: 'var(--color-text-dim)', cursor: 'pointer', fontSize: '12px', padding: 0 }}>更换资料</button>
              <span style={{ color: '#ddd' }}>|</span>
              <button type="button" onClick={handleClearCache} style={{ background: 'none', border: 'none', color: 'var(--color-text-dim)', cursor: 'pointer', fontSize: '12px', padding: 0 }}>退出</button>
            </>
          )}
          {!isAdmin && !hasCached && !passportIdentity?.identified && (
            <span>必填项已用 <span style={{ color: '#e53e3e' }}>*</span> 标注</span>
          )}
          {!isAdmin && passportIdentity?.identified && (
            <>
              <span style={{ fontSize: '10px', padding: '1px 6px', background: '#f3e5f5', color: '#7b1fa2', fontWeight: 500, display: 'inline-flex', alignItems: 'center', gap: '2px' }}>
                <i className="fa-solid fa-globe" style={{ fontSize: '8px' }} /> Utterlog
              </span>
              <span>{passportIdentity.nickname}</span>
            </>
          )}
        </div>
      </div>

      {/* Info fields (for new/editing visitors) */}
      {showInfoFields && (
        <div className="comment-info-fields">
          <div className="comment-info-field">
            <i className="fa-regular fa-user" style={{ fontSize: '12px', color: '#bbb' }} />
            <input ref={nameRef} key={`n-${fieldsEpoch}`} defaultValue={name} onChange={e => setName(e.target.value)} placeholder="昵称*"
              name="author" autoComplete="name" autoCapitalize="off" spellCheck={false} aria-label="昵称"
              className="comment-field-input"
              style={{ flex: 1, minWidth: 0, border: 'none', outline: 'none', background: 'transparent', color: 'var(--color-text-main)' }} />
          </div>
          <div className="comment-info-field">
            <i className="fa-regular fa-envelope" style={{ fontSize: '12px', color: '#bbb' }} />
            <input ref={emailRef} key={`e-${fieldsEpoch}`} defaultValue={email} onChange={e => setEmail(e.target.value)} placeholder="邮箱*" type="email"
              name="email" autoComplete="email" autoCapitalize="off" spellCheck={false} aria-label="邮箱"
              className="comment-field-input"
              style={{ flex: 1, minWidth: 0, border: 'none', outline: 'none', background: 'transparent', color: 'var(--color-text-main)' }} />
          </div>
          <div className="comment-info-field">
            <i className="fa-regular fa-globe" style={{ fontSize: '12px', color: '#bbb' }} />
            <input ref={urlRef} key={`u-${fieldsEpoch}`} defaultValue={url} onChange={e => setUrl(e.target.value)} placeholder="网站"
              name="url" autoComplete="url" autoCapitalize="off" spellCheck={false} aria-label="网站"
              className="comment-field-input"
              style={{ flex: 1, minWidth: 0, border: 'none', outline: 'none', background: 'transparent', color: 'var(--color-text-main)' }} />
          </div>
        </div>
      )}

      {/* Textarea */}
      <div style={{ position: 'relative' }}>
        <div className="comment-textarea-row" style={{ borderBottom: showEmoji ? 'none' : undefined }}>
          <i className="fa-regular fa-pen-to-square" style={{ fontSize: '12px', color: '#bbb', marginTop: '4px' }} />
          <textarea
            ref={textareaRef}
            value={content}
            onChange={e => setContent(e.target.value)}
            placeholder={noun}
            className="comment-textarea"
            style={{
              flex: 1, border: 'none', outline: 'none', resize: 'vertical',
              lineHeight: 1.7, background: 'transparent',
              color: 'var(--color-text-main)', fontFamily: 'inherit', padding: 0,
            }}
          />
        </div>

        {/* Emoji button inside textarea area */}
        <div style={{ position: 'absolute', left: '12px', bottom: '8px' }}>
          <button type="button" onClick={() => setShowEmoji(!showEmoji)} title="表情"
            style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '4px', color: showEmoji ? 'var(--color-primary)' : 'var(--color-text-dim)', fontSize: '18px', display: 'flex', alignItems: 'center', transition: 'color 0.15s' }}>
            <i className="fa-regular fa-face-smile" />
          </button>
        </div>

        {/* 评论礼仪提示 */}
        {/* opacity 与 transition 已挪进 CSS（themes/_base/blog-components.css 的
            .comment-hint）。留在这里的话是行内样式，只有 !important 压得住，
            而分层之后 important 的优先级会反转、把主题的覆盖顶掉。 */}
        <span className="comment-hint" style={{
          position: 'absolute', right: '34px', bottom: '8px',
          fontSize: '11px', color: 'var(--color-text-dim, #999)',
          display: 'inline-flex', alignItems: 'center', gap: '4px',
          pointerEvents: 'none', userSelect: 'none',
        }}>
          <i className="fa-regular fa-circle-exclamation" style={{ fontSize: '11px' }} />
          请理性讨论，禁止广告及无关内容
        </span>

        {/* Emoji panel */}
        {showEmoji && (
          <div ref={emojiRef} style={{
            position: 'absolute', left: '8px', bottom: '36px', zIndex: 50,
            width: '342px', padding: '6px',
            background: 'var(--color-bg-card, #fff)', border: '1px solid var(--color-border, #eee)',
            boxShadow: '0 -4px 16px rgba(0,0,0,0.08)',
            display: 'grid', gridTemplateColumns: 'repeat(10, 32px)', gap: '1px',
            maxHeight: '176px', overflowY: 'auto', overflowX: 'hidden',
          }}>
            {emojiPack.emojis.map(e => (
              <button key={e.slug} type="button" title={e.name}
                onClick={() => {
                  const tag = `[:${e.slug}:]`;
                  const ta = textareaRef.current;
                  if (ta) {
                    const start = ta.selectionStart, end = ta.selectionEnd;
                    setContent(content.slice(0, start) + tag + content.slice(end));
                    setTimeout(() => { ta.focus(); ta.selectionStart = ta.selectionEnd = start + tag.length; }, 0);
                  } else {
                    setContent(content + tag);
                  }
                }}
                style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '2px', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'transform 0.15s', width: '32px', height: '32px' }}
                onMouseEnter={ev => { ev.currentTarget.style.transform = 'scale(1.2)'; }}
                onMouseLeave={ev => { ev.currentTarget.style.transform = 'scale(1)'; }}
              >
                <img src={`/emoji/bilibili/${e.file}`} alt={e.name} style={{ width: '28px', height: '28px', objectFit: 'contain' }} />
              </button>
            ))}
          </div>
        )}
      </div>

    </div>

    {/* Bottom: captcha + submit (outside the border box) */}
    <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', marginTop: '12px', gap: '8px' }}>
      {!isAdmin && (
        <CommentCaptcha key={captchaVersion} onVerified={setCaptchaResult} onReset={() => { setCaptchaResult(null); setCaptchaVersion((value) => value + 1); }} />
      )}
      <button type="submit" disabled={submitting} className="comment-submit-button"
        style={{ padding: '8px 20px', fontSize: '13px', fontWeight: 600, border: 'none', background: 'var(--color-primary)', color: 'var(--color-primary-text, #fff)', cursor: submitting ? 'wait' : 'pointer', opacity: submitting ? 0.6 : 1, display: 'flex', alignItems: 'center', justifyContent: 'center', minWidth: '80px' }}>
        {submitting ? (
          <LoadingSpinner size={14} color="currentColor" />
        ) : `提交${noun}`}
      </button>
    </div>
    </form>
  );
}
