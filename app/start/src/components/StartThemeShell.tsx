import { Suspense, useState, type ReactNode } from 'react';
import { Providers } from '@/components/AppProviders';
import LazyScript from '@/components/LazyScript';
import { ThemeProvider, type ThemeContextData } from '@/lib/theme-context';
import { getThemeComponents } from '@/lib/theme';
import { SlotFooter, SlotHead } from '@/lib/slots';
import PageViewTracker from '@/components/blog/PageViewTracker';
import NavigationProgress from '@/components/blog/NavigationProgress';
import { NavigationProvider } from '@/lib/navigation';
import { useRouterState } from '@tanstack/react-router';
import { homePublicPathname } from '../lib/home-pagination';

/** 正文容器的锚点 id。主题布局里那个正文容器要挂上同一个 id。 */
export const MAIN_CONTENT_ID = 'main-content';

/**
 * 跳到正文的快捷链接。
 *
 * 键盘用户进页面第一个 Tab 停的就是它 —— 按回车直接落到正文，绕开整排
 * 导航。链接平时收到视口外（不是 display:none，那样读屏软件也读不到），
 * 聚焦时才挪回屏幕左上角。
 */
export function SkipLink() {
  const [focused, setFocused] = useState(false);
  return (
    <a
      href={`#${MAIN_CONTENT_ID}`}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={{
        position: 'fixed',
        top: focused ? '8px' : '-100px',
        left: '8px',
        zIndex: 100000,
        padding: '10px 16px',
        background: 'var(--color-primary, #0052D9)',
        color: 'var(--color-primary-text, #fff)',
        fontSize: '14px',
        lineHeight: 1.4,
        textDecoration: 'none',
        borderRadius: '4px',
        boxShadow: '0 4px 12px rgba(0,0,0,0.2)',
      }}
    >
      跳到正文
    </a>
  );
}

export function StartThemeShell({
  ctx,
  children,
}: {
  ctx: ThemeContextData;
  children: ReactNode;
}) {
  const theme = getThemeComponents(ctx.theme.name);
  const ThemeLayout = theme.Layout;
  const location = useRouterState({ select: (state) => state.location });
  const searchParams = Object.fromEntries(new URLSearchParams(location.searchStr));
  // 首页分页在 router 内部是 '/' + ?page=2，地址栏是 /page/2。usePathname 的
  // 消费方（导航高亮、PageViewTracker、Azure Header 的点击态）看的应该是地址栏
  // 那一个：Header 拿 <a> 的 pathname 跟它比对，两边口径不一致时点分页会把
  // 右上角的 spinner 点亮，而重置它的 effect 依赖 pathname、永远等不到变化，
  // 于是那个圈一直转到 8 秒兜底才停。
  const pathname = homePublicPathname(location);

  return (
    <NavigationProvider pathname={pathname} searchParams={searchParams}>
      <Providers>
        <ThemeProvider value={ctx}>
          <SlotHead options={ctx.options} />
          {/* 放在 Suspense 外面：pending 期间 fallback 会把里面的一切替换掉，
              skip-link 恰好在最需要它的时候消失。 */}
          <SkipLink />
          <LazyScript src="https://id.utterlog.com/static/passport.js" strategy="lazyOnload" />
          {/* 必须在 Suspense 外：放里面的话 pending 期间会被 fallback
              一起替换掉，正好在最需要它的时候消失。 */}
          <NavigationProgress />
          <Suspense fallback={<main style={{ minHeight: '100vh' }} aria-busy="true" />}>
            <ThemeLayout>
              <PageViewTracker />
              {children}
            </ThemeLayout>
          </Suspense>
          <SlotFooter options={ctx.options} />
        </ThemeProvider>
      </Providers>
    </NavigationProvider>
  );
}
