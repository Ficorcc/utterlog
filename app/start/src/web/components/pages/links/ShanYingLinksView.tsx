'use client';

import api from '@/lib/api';
import { siteFaviconUrl } from '@/lib/site-favicon';
import { safeHttpUrl, safeImageUrl } from '@shared/safe-url';
import { parseLinkTags } from '@shared/link-tags';
import { LinkTagIcons, LinkTagLegend } from './LinkTagBadge';
import { applyImageFallback } from '@/lib/image-fallback';
import { useThemeContext } from '@/lib/theme-context';
import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useFocusTrap } from '@/components/ui/Modal';

interface FriendLink {
  id: number;
  name: string;
  url: string;
  description?: string;
  logo?: string;
  avatar?: string;
  /** 服务端抓回来存在本地的站点 favicon（/uploads/link-icons/…），最稳的兜底。 */
  icon_url?: string;
  group_name?: string;
  rss_url?: string;
  tags?: string;
}

interface LinkGroup {
  key: string;
  name: string;
  icon?: string;
}

const DEFAULT_GROUP_KEY = 'default';

function normalizeGroupKey(value: unknown) {
  return String(value || '').trim() || DEFAULT_GROUP_KEY;
}

function normalizeGroupIcon(value: unknown) {
  const raw = String(value || '').trim();
  const match = raw.match(/class=["']([^"']+)["']/i);
  return (match ? match[1] : raw).replace(/\s+/g, ' ').trim();
}

function parseGroups(raw: unknown): LinkGroup[] {
  const fallback = [{ key: DEFAULT_GROUP_KEY, name: '朋友', icon: 'fa-regular fa-folder' }];
  if (!raw) return fallback;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed)) return fallback;
    const seen = new Set<string>();
    const groups = parsed.flatMap((item: any) => {
      const key = normalizeGroupKey(typeof item === 'string' ? item : item?.key ?? item?.name);
      if (seen.has(key)) return [];
      seen.add(key);
      return [{
        key,
        name: String(typeof item === 'string' ? item : item?.name ?? item?.key ?? '朋友').trim() || '朋友',
        icon: normalizeGroupIcon(typeof item === 'string' ? '' : item?.icon) || 'fa-regular fa-folder',
      }];
    });
    return groups.length ? groups : fallback;
  } catch {
    return fallback;
  }
}

function avatarOf(link: FriendLink) {
  // 服务端算好的头像优先（手填 logo → Gravatar → 本地缓存的站点图标），
  // 都没有就别再去找 favicon.la：那个服务在国内基本连不上，而且以前每次
  // 失败都会把同一个 URL 无限重试，把浏览器连接池占满，页面上的其它图片
  // （含随机封面）也跟着加载不出来。没有头像就露出首字母色块。
  return link.avatar || link.logo || link.icon_url || '';
}

function initialOf(name: string) {
  return name ? name.trim().charAt(0).toUpperCase() : '?';
}

export default function ShanYingLinksView({
  initialLinks,
  initialOptions,
}: {
  initialLinks?: FriendLink[];
  initialOptions?: Record<string, string>;
} = {}) {
  const { site, owner } = useThemeContext();
  const hasInitialData = initialLinks !== undefined;
  const [links, setLinks] = useState(initialLinks || []);
  const [groups, setGroups] = useState<LinkGroup[]>(parseGroups(initialOptions?.link_groups));
  const [loading, setLoading] = useState(!hasInitialData);
  const [showApply, setShowApply] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [activeTag, setActiveTag] = useState('');
  const [currentOrigin, setCurrentOrigin] = useState('');
  const [applying, setApplying] = useState(false);
  const [form, setForm] = useState({ name: '', url: '', description: '', logo: '', avatar: '', rss_url: '', email: '' });
  // 两个弹窗的容器：焦点陷阱挂在这上面
  const profileModalRef = useRef<HTMLDivElement>(null);
  const applyModalRef = useRef<HTMLDivElement>(null);

  useFocusTrap({ active: showProfile, containerRef: profileModalRef });
  useFocusTrap({ active: showApply, containerRef: applyModalRef });

  useEffect(() => setCurrentOrigin(window.location.origin), []);

  const siteUrl = (site.url || currentOrigin).replace(/\/+$/, '');
  const avatarSource = owner.avatar || site.logo || site.favicon;
  const avatarUrl = avatarSource && siteUrl ? new URL(avatarSource, `${siteUrl}/`).href : avatarSource || '';
  const profileRows = [
    { label: '站点名称', value: site.title || owner.nickname || '我的博客' },
    { label: '站点描述', value: site.description || site.subtitle || owner.bio || '' },
    { label: '站点网址', value: siteUrl ? `${siteUrl}/` : '' },
    { label: 'RSS 链接', value: siteUrl ? `${siteUrl}/feed` : '' },
    { label: '头像地址', value: avatarUrl },
  ].filter((row) => row.value);

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`已复制${label}`);
    } catch {
      toast.error('复制失败，请检查浏览器剪贴板权限');
    }
  };

  useEffect(() => {
    if (hasInitialData) return;
    setLoading(true);
    Promise.all([api.get('/links', { params: { per_page: 500 } }), api.get('/options')])
      .then(([linksRes, optionsRes]: any[]) => {
        const items = linksRes.data || [];
        setLinks(items.filter((item: any) => item.status === 'publish' || item.status === 1));
        setGroups(parseGroups((optionsRes.data || optionsRes || {}).link_groups));
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [hasInitialData]);

  useEffect(() => {
    if (!showApply && !showProfile) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (!applying) setShowApply(false);
        setShowProfile(false);
      }
    };
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener('keydown', onKey);
    };
  }, [showApply, showProfile, applying]);

  const sections = useMemo(() => {
    const groupMap = new Map(groups.map((group) => [group.key, group]));
    const order = groups.map((group) => group.key);
    const buckets = new Map<string, FriendLink[]>();
    links.forEach((link) => {
      if (activeTag && !parseLinkTags(link.tags).includes(activeTag)) return;
      const key = normalizeGroupKey(link.group_name);
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key)!.push(link);
      if (!order.includes(key)) order.push(key);
    });
    return order.flatMap((key) => {
      const items = buckets.get(key) || [];
      if (!items.length) return [];
      return [{
        key,
        name: groupMap.get(key)?.name || (key === DEFAULT_GROUP_KEY ? '朋友' : key),
        icon: groupMap.get(key)?.icon || 'fa-regular fa-folder',
        items,
      }];
    });
  }, [groups, links, activeTag]);

  const handleApply = async () => {
    if (!form.name.trim()) return toast.error('请输入站点名称');
    if (!form.url.trim()) return toast.error('请输入站点地址');
    setApplying(true);
    try {
      await api.post('/links/apply', {
        name: form.name.trim(),
        url: form.url.trim(),
        description: form.description.trim(),
        logo: form.logo.trim() || siteFaviconUrl(form.url.trim()),
        avatar: form.avatar.trim(),
        rss_url: form.rss_url.trim(),
        email: form.email.trim(),
      });
      toast.success('申请已提交，审核通过后将显示');
      setForm({ name: '', url: '', description: '', logo: '', avatar: '', rss_url: '', email: '' });
      setShowApply(false);
    } catch {
      toast.error('提交失败，请稍后重试');
    } finally {
      setApplying(false);
    }
  };

  // 真 <form> 的 submit 事件：回车提交与点「提交申请」按钮走同一条路。
  // 提交按钮是 type="submit"（用 form 属性挂在表单上），点击时浏览器也会
  // 触发这个事件 —— 按钮上不再挂 onClick，避免一次点击跑两遍。
  const handleApplyFormSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleApply();
  };

  return (
    <div className="sy-links-page">
      <header className="sy-links-head">
        <h1><i className="fa-solid fa-link" aria-hidden="true" />友链</h1>
        <div className="sy-links-head-actions">
          <button type="button" className="sy-links-profile-button" onClick={() => setShowProfile(true)} aria-label="查看我的站点资料" title="我的站点资料">
            <i className="fa-regular fa-address-card" aria-hidden="true" />
          </button>
          <button type="button" className="sy-links-apply-button" onClick={() => setShowApply(true)}>
            <i className="fa-solid fa-plus" aria-hidden="true" />
            <span>申请友链</span>
          </button>
        </div>
      </header>

      <p className="sy-links-intro">在独立的角落，遇见同样认真记录生活的人。</p>

      <LinkTagLegend
        linkTags={links.map((link) => link.tags)}
        active={activeTag}
        onToggle={(key) => setActiveTag((current) => (current === key ? '' : key))}
      />

      {loading ? (
        <p className="sy-links-empty">加载中…</p>
      ) : sections.length === 0 ? (
        <p className="sy-links-empty">{activeTag ? '该标签下暂无友链' : '暂无友链'}</p>
      ) : sections.map((section) => (
        <section className="sy-links-group" key={section.key}>
          <header>
            <h2><i className={section.icon} aria-hidden="true" />{section.name}</h2>
            <span>{section.items.length} 个邻居</span>
          </header>
          <div className="sy-links-grid">
            {section.items.map((link) => {
              // 库里可能有历史脏数据（老版本没限制协议）。非 http/https 的地址
              // 不渲染成可点链接 —— 一个 javascript: 的 href 会在访客的浏览器
              // 里执行，而访客正站在这个站上。
              const href = safeHttpUrl(link.url);
              const avatar = safeImageUrl(avatarOf(link));
              const content = (
                <>
                  <span className="sy-link-avatar">
                    <span className="sy-link-avatar-initial" aria-hidden="true">{initialOf(link.name)}</span>
                    {avatar ? (
                      <img
                        src={avatar}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        // 站点图标统一按 32×32 渲染（CSS 里 .sy-link-avatar
                        // 就是这个尺寸），把尺寸写进属性，图片进场前位置就定了，
                        // 不会把整排友链顶一下。
                        width={32}
                        height={32}
                        onError={(event) => { applyImageFallback(event.currentTarget, link.icon_url || ''); }}
                      />
                    ) : null}
                  </span>
                  <strong>{link.name}</strong>
                  <LinkTagIcons tags={link.tags} />
                  {link.rss_url && <i className="sy-link-status" aria-label="已订阅 RSS" />}
                </>
              );
              return href ? (
                <a
                  className="sy-link-chip"
                  href={href}
                  key={link.id}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={link.description || link.name}
                >
                  {content}
                </a>
              ) : (
                <span className="sy-link-chip" key={link.id} title={link.description || link.name}>
                  {content}
                </span>
              );
            })}
          </div>
        </section>
      ))}

      {showProfile && (
        <div className="sy-link-modal-backdrop">
          {/* 点背景关闭：原来整块遮罩 div 挂 onClick，键盘用户触发不了。
              背景单独是一层真正的 button（覆盖整屏、垫在弹窗下面）。 */}
          <button type="button" aria-label="关闭站点资料" onClick={() => setShowProfile(false)}
            style={{ position: 'absolute', inset: 0, zIndex: 0, width: '100%', height: '100%', padding: 0, border: 'none', background: 'transparent', cursor: 'default' }} />
          <div ref={profileModalRef} className="sy-link-modal sy-link-profile-modal" role="dialog" aria-modal="true" aria-labelledby="sy-link-profile-title" tabIndex={-1} style={{ position: 'relative', zIndex: 1 }}>
            <header>
              <h2 id="sy-link-profile-title">我的站点资料</h2>
              <div className="sy-link-profile-actions">
                <button type="button" aria-label="复制全部站点资料" title="复制全部" onClick={() => void copyText(profileRows.map((row) => `${row.label}：${row.value}`).join('\n'), '全部资料')}><i className="fa-regular fa-copy" aria-hidden="true" /></button>
                <button type="button" aria-label="关闭站点资料" title="关闭" onClick={() => setShowProfile(false)}><i className="fa-regular fa-xmark" aria-hidden="true" /></button>
              </div>
            </header>
            <div className="sy-link-profile-hero">
              <img
                src={avatarUrl || (siteUrl ? siteFaviconUrl(siteUrl) : '')}
                alt=""
                // 资料卡头像固定 72×72（见 .sy-link-profile-hero > img）
                width={72}
                height={72}
                onError={(event) => { event.currentTarget.style.visibility = 'hidden'; }}
              />
              <div>
                <strong>{site.title || owner.nickname || '我的博客'}</strong>
                <p>{site.description || site.subtitle || owner.bio}</p>
                {owner.nickname && <span>{owner.nickname}</span>}
              </div>
            </div>
            <dl className="sy-link-profile-rows">
              {profileRows.map((row) => (
                <div className="sy-link-profile-row" key={row.label}>
                  <dt>{row.label}</dt>
                  <dd>{row.value}</dd>
                  <button type="button" aria-label={`复制${row.label}`} title={`复制${row.label}`} onClick={() => void copyText(row.value, row.label)}><i className="fa-regular fa-copy" aria-hidden="true" /></button>
                </div>
              ))}
            </dl>
          </div>
        </div>
      )}

      {showApply && (
        <div className="sy-link-modal-backdrop">
          {/* 点背景关闭：原来整块遮罩 div 挂 onClick，键盘用户触发不了。
              背景单独是一层真正的 button（覆盖整屏、垫在弹窗下面）。 */}
          <button type="button" aria-label="关闭申请弹窗" onClick={() => !applying && setShowApply(false)}
            style={{ position: 'absolute', inset: 0, zIndex: 0, width: '100%', height: '100%', padding: 0, border: 'none', background: 'transparent', cursor: 'default' }} />
          <div ref={applyModalRef} className="sy-link-modal" role="dialog" aria-modal="true" aria-labelledby="sy-link-modal-title" tabIndex={-1} style={{ position: 'relative', zIndex: 1 }}>
            <header>
              <div><p>LET’S CONNECT</p><h2 id="sy-link-modal-title">让我们成为邻居</h2></div>
              <button type="button" aria-label="关闭" onClick={() => !applying && setShowApply(false)}><i className="fa-regular fa-xmark" /></button>
            </header>
            <p className="sy-link-modal-intro">填写站点资料，审核通过后会在友链页展示。</p>
            <form className="sy-link-form" id="sy-link-apply-form" onSubmit={handleApplyFormSubmit}>
              <label>站点名称 *<input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="我的博客" /></label>
              <label>站点地址 *<input value={form.url} onChange={(event) => setForm({ ...form, url: event.target.value })} placeholder="https://example.com" /></label>
              <label className="sy-link-form-wide">一句介绍<textarea value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} placeholder="你在这里记录些什么？" rows={2} /></label>
              <label>头像地址<input value={form.avatar} onChange={(event) => setForm({ ...form, avatar: event.target.value })} placeholder="留空自动获取" /></label>
              <label>RSS 地址<input value={form.rss_url} onChange={(event) => setForm({ ...form, rss_url: event.target.value })} placeholder="https://example.com/feed.xml" /></label>
              <label className="sy-link-form-wide">联系邮箱<input type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} placeholder="方便通知审核结果（选填）" /></label>
            </form>
            <footer>
              <button type="button" onClick={() => !applying && setShowApply(false)}>取消</button>
              <button type="submit" form="sy-link-apply-form" className="primary" disabled={applying}>{applying ? '提交中…' : '提交申请'}</button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
