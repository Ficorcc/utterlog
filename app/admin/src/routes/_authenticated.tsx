import { useEffect, useState, Suspense, Component, type ErrorInfo, type ReactNode } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { useNavigate, Outlet } from '@/lib/router';
import { useAuthStore } from '@/lib/store';
import DashboardLayout from '@/layouts/DashboardLayout';
import { Spinner } from '@/components/ui';
import { loadSiteOptions } from '@/lib/site';
import ErrorBoundary from '@/components/ErrorBoundary';

export const Route = createFileRoute('/_authenticated')({
  component: AuthGate,
});

/**
 * ChunkErrorBoundary — auto-reloads the page when a lazy-loaded chunk 404s.
 * Happens when the server rebuilt during the user's session: their cached
 * shell references chunk hashes that no longer exist. Detect once, hard reload.
 * Uses sessionStorage to avoid infinite reload loops.
 */
class ChunkErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(err: Error) {
    const isChunkError =
      err?.name === 'ChunkLoadError' ||
      /Loading chunk|dynamically imported module|Failed to fetch/i.test(err?.message || '');
    if (isChunkError) {
      const key = '__utterlog_chunk_reload';
      const last = Number(sessionStorage.getItem(key) || 0);
      const now = Date.now();
      if (now - last > 10_000) {
        sessionStorage.setItem(key, String(now));
        window.location.reload();
      }
      return { failed: true };
    }
    throw err;
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('App error:', error, info);
  }

  override render() {
    if (this.state.failed) {
      return (
        <div className="text-sm text-muted-foreground" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh' }}>
          页面已更新，正在刷新…
        </div>
      );
    }
    return this.props.children;
  }
}

/**
 * AuthGate — blocks protected routes until auth hydrates from localStorage.
 */
function AuthGate() {
  const navigate = useNavigate();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const runCheck = async () => {
      // 会话令牌在 HttpOnly Cookie 里，JS 看不到；必须向服务端确认
      // （/auth/me 401 时 api 拦截器会先用 Cookie 尝试刷新一次）。
      const valid = await useAuthStore.getState().checkAuth();
      if (cancelled) return;
      if (!valid) {
        navigate('/login', { replace: true });
        return;
      }
      setReady(true);
      // 站点信息拉不到不影响后台壳渲染，但不能一声不响。
      void loadSiteOptions().catch((error) => {
        console.error('加载站点信息失败：', error);
      });
    };
    if (useAuthStore.persist.hasHydrated()) {
      void runCheck();
    } else {
      const unsub = useAuthStore.persist.onFinishHydration(() => { void runCheck(); });
      return () => { cancelled = true; unsub(); };
    }
    return () => { cancelled = true; };
  }, [navigate]);

  if (!ready) {
    return <RouteLoading />;
  }
  return (
    <DashboardLayout>
      <ErrorBoundary>
        <ChunkErrorBoundary>
          {/* 透明占位 + 顶部细进度条：侧栏/头部保持可见，仅内容区轻微闪动 */}
          <Suspense fallback={<RouteFallback />}>
            <Outlet />
          </Suspense>
        </ChunkErrorBoundary>
      </ErrorBoundary>
    </DashboardLayout>
  );
}

// 路由 chunk 加载中的占位：顶部 2px 蓝色不定进度条，主内容区透明。
function RouteFallback() {
  return (
    <div className="relative w-full min-h-25">
      <div
        aria-hidden
        className="fixed inset-x-0 top-0 h-0.5 z-100 pointer-events-none bg-primary"
        style={{
          backgroundSize: '40% 100%',
          backgroundRepeat: 'no-repeat',
          animation: 'routeFallbackBar 1.2s linear infinite',
        }}
      />
    </div>
  );
}

// 鉴权未就绪 / 主 loading：固定全屏遮罩，viewport 中央。
function RouteLoading() {
  return <Spinner overlay />;
}
