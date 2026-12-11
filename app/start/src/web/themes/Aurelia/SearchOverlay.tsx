'use client';

/**
 * Aurelia · 琉璃 —— 搜索浮层
 *
 * 对应原主题 footer.php 的 #search-overlay 与 theme.js 的搜索段：
 * 居中玻璃卡、热门标签、近期搜索（存本地）、输入即检索（260ms 节流）。
 *
 * 与原主题的差别：检索走后端 /api/v1/search（Utterlog 自己的接口），
 * 回车进入 /search?q= 搜索页，不再走 WordPress 的 ?s= 参数。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import PostLink from '@/components/blog/PostLink';
import { useThemeContext } from '@/lib/theme-context';
import { AURELIA_PANEL_EVENT, Icon, lockBodyScroll, unlockBodyScroll } from './aurelia-shared';

const RECENT_KEY = 'aurelia-recent-searches';
const RECENT_MAX = 6;

function readRecent(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((item) => typeof item === 'string').slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

function pushRecent(term: string) {
  const value = term.trim();
  if (value.length < 2) return;
  try {
    const next = [value, ...readRecent().filter((item) => item !== value)].slice(0, RECENT_MAX);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // 隐私模式下没有 localStorage —— 忽略即可。
  }
}

export default function SearchOverlay() {
  const ctx = useThemeContext();
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState('');
  const [results, setResults] = useState<any[]>([]);
  const [status, setStatus] = useState('');
  const [recent, setRecent] = useState<string[]>([]);
  const [typing, setTyping] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const timerRef = useRef(0);

  const hotTags = useMemo(
    () => [...(ctx.tags || [])].sort((a, b) => Number(b.count || 0) - Number(a.count || 0)).slice(0, 8),
    [ctx.tags],
  );

  const close = useCallback(() => {
    setOpen(false);
    unlockBodyScroll();
  }, []);

  const show = useCallback(() => {
    setRecent(readRecent());
    setOpen(true);
    lockBodyScroll();
    window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 120);
  }, []);

  // 侧栏 / 顶栏的搜索按钮通过事件打开；「/」快捷键同理。
  useEffect(() => {
    const onPanel = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail === 'search') show();
    };
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typingInField = !!target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
      if (event.key === '/' && !typingInField && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        show();
      }
    };
    window.addEventListener(AURELIA_PANEL_EVENT, onPanel);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener(AURELIA_PANEL_EVENT, onPanel);
      window.removeEventListener('keydown', onKey);
    };
  }, [show]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, close]);

  const runSearch = useCallback(async (value: string) => {
    const query = value.trim();
    if (query.length < 2) {
      setResults([]);
      setStatus('');
      return;
    }
    try {
      const response = await fetch(`/api/v1/search?q=${encodeURIComponent(query)}&limit=8`, { cache: 'no-store' });
      if (!response.ok) throw new Error('search failed');
      const payload = await response.json();
      const data = payload?.data || payload || {};
      const list = Array.isArray(data.results) ? data.results : [];
      setResults(list);
      setStatus(list.length ? `${list.length} 条内容` : '没有找到匹配的内容');
    } catch {
      setResults([]);
      setStatus('检索失败，按回车直接搜索');
    }
  }, []);

  const onInput = (value: string) => {
    setTerm(value);
    setTyping(value.length > 0);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => { void runSearch(value); }, 260);
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const value = term.trim();
    if (!value) return;
    pushRecent(value);
    setRecent(readRecent());
    window.location.assign(`/search?q=${encodeURIComponent(value)}`);
  };

  const pickRecent = (value: string) => {
    setTerm(value);
    setTyping(true);
    void runSearch(value);
  };

  return (
    <div
      className={`search${open ? ' is-open' : ''}`}
      id="search-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="搜索站点"
      hidden={!open}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="search__box">
        <form className={`search__form${typing ? ' is-typing' : ''}`} role="search" onSubmit={submit}>
          <Icon name="search" size={21} className="search__icon" />
          <input
            ref={inputRef}
            className="search__input"
            type="search"
            value={term}
            onChange={(event) => onInput(event.target.value)}
            placeholder="搜索文章、页面、标签……"
            aria-label="搜索"
            autoComplete="off"
          />
          <span className="search__esc" aria-hidden="true">ESC</span>
        </form>

        <div className="search__body">
          <div data-search-suggest>
            {hotTags.length ? (
              <section className="search__section">
                <span className="search__section-label">热门标签</span>
                <div className="search__tags">
                  {hotTags.map((tag) => (
                    <a className="tag-pill" key={tag.id} href={`/tags/${encodeURIComponent(tag.slug)}`}>{tag.name}</a>
                  ))}
                </div>
              </section>
            ) : null}

            <section className="search__section">
              <span className="search__section-label">近期</span>
              <div data-search-recent>
                {recent.length ? (
                  <div className="search__tags" data-search-recent-list>
                    {recent.map((item) => (
                      <button className="tag-pill" type="button" key={item} onClick={() => pickRecent(item)}>{item}</button>
                    ))}
                  </div>
                ) : (
                  <p className="search__empty" data-search-recent-empty>没有近期搜索</p>
                )}
              </div>
            </section>
          </div>

          <section className="search__section" data-search-result-section hidden={!status && !results.length}>
            <span className="search__section-label" data-search-status>{status}</span>
            <ul className="search__results" data-search-results>
              {results.map((item: any) => (
                <li key={item.id}>
                  <PostLink post={{ id: item.id, slug: item.slug, title: item.title, published_at: item.published_at }}>
                    <span className="search__result-type">文章</span>
                    <span>{item.title}</span>
                    <small>/{item.slug}</small>
                  </PostLink>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <p className="search__hint">回车查看全部结果 · ESC 关闭</p>
      </div>
    </div>
  );
}
