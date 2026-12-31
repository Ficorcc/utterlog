import { create } from 'zustand';
import toast from 'react-hot-toast';
import { persist } from 'zustand/middleware';
import { authApi } from './api';

interface User {
  id: number;
  username: string;
  email: string;
  nickname?: string;
  role: string;
  avatar?: string;
  url?: string;
  bio?: string;
}

// 后台会话令牌自 2026-12-31 起改为 HttpOnly + Secure + SameSite=Strict Cookie
// （utterlog_admin_access / utterlog_admin_refresh），由服务端签发和清理：
// localStorage 里只保留展示用的 user 与 isAuthenticated，不再存任何 token。
// 这样同源的第三方脚本 / XSS 即使能跑也读不到 30 天有效的 refresh token；
// 服务端 token_version 吊销机制继续生效（登出 / 改密码 +1）。

interface AuthState {
  user: User | null;
  accessToken: string | null;
  refreshToken: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  pending2FA: string | null; // temp_token for 2FA validation

  login: (email: string, password: string) => Promise<void>;
  validate2FA: (code: string) => Promise<void>;
  cancel2FA: () => void;
  clearSession: () => void;
  logout: () => void;
  setAccessToken: (token: string) => void;
  setTokens: (accessToken: string, refreshToken: string) => void;
  setUser: (user: User | null) => void;
  setAuth: (user: User, accessToken?: string, refreshToken?: string) => void;
  checkAuth: () => Promise<boolean>;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      user: null,
      accessToken: null,
      refreshToken: null,
      isAuthenticated: false,
      isLoading: false,
      pending2FA: null,

      login: async (email: string, password: string) => {
        set({ isLoading: true });
        try {
          const response: any = await authApi.login(email, password);
          const data = response.data;

          // 2FA required
          if (data.require_2fa) {
            set({ isLoading: false, pending2FA: data.temp_token });
            return;
          }

          const { user } = data;
          set({
            user,
            accessToken: null,
            refreshToken: null,
            isAuthenticated: true,
            isLoading: false,
            pending2FA: null,
          });
        } catch (error) {
          set({ isLoading: false });
          throw error;
        }
      },

      validate2FA: async (code: string) => {
        const { pending2FA } = get();
        if (!pending2FA) throw new Error('No pending 2FA');
        set({ isLoading: true });
        try {
          const response: any = await authApi.validate2FA(pending2FA, code);
          const { user } = response.data;
          set({
            user,
            accessToken: null,
            refreshToken: null,
            isAuthenticated: true,
            isLoading: false,
            pending2FA: null,
          });
        } catch (error) {
          set({ isLoading: false });
          throw error;
        }
      },

      cancel2FA: () => {
        set({ pending2FA: null, isLoading: false });
      },

      clearSession: () => {
        set({
          user: null,
          accessToken: null,
          refreshToken: null,
          isAuthenticated: false,
          isLoading: false,
          pending2FA: null,
        });
      },

      logout: () => {
        // 关键：先把令牌**取出来**显式挂到登出请求上。
        //
        // axios 的请求拦截器是异步执行的，等它跑到时下面这行 clearSession()
        // 早就把 accessToken 清成 null 了 —— 请求不带 Authorization，服务端
        // 收到 401、不会把令牌版本 +1，错误又被吞掉。
        // 「登出」于是又变回纯粹的界面动作：别人捡到那把令牌照样能用满 30 天。
        //
        // 服务端把令牌版本 +1 之后，这个账号之前签发的令牌（access 和 refresh
        // 都算，含别的设备上还没退的那几把）全部作废。
        // Cookie 由浏览器自动携带；服务端把 token_version +1 后一并清 Cookie。
        // 登出请求失败意味着服务端没有把令牌版本 +1，必须告诉用户。
        authApi.logout().catch((error) => {
          toast.error('登出请求失败，服务端令牌可能仍然有效，请稍后重试');
          console.error('登出请求失败：', error);
        });
        get().clearSession();
      },

      setAccessToken: (token: string) => {
        set({ accessToken: token });
      },

      setTokens: (accessToken: string, refreshToken: string) => {
        set({ accessToken, refreshToken });
      },

      setUser: (user: User | null) => {
        set({ user, isAuthenticated: !!user });
      },

      setAuth: (user: User, _accessToken?: string, _refreshToken?: string) => {
        set({ user, accessToken: null, refreshToken: null, isAuthenticated: true });
      },

      checkAuth: async () => {
        try {
          const response: any = await authApi.me();
          set({ user: response.data, isAuthenticated: true });
          return true;
        } catch (err: any) {
          // 401 = token invalid, clear auth
          // Network error / other = backend unreachable, keep auth state
          const status = err?.response?.status;
          if (status === 401 || status === 403) {
            set({ user: null, accessToken: null, refreshToken: null, isAuthenticated: false });
            return false;
          }
          // Backend unreachable — trust existing token
          return true;
        }
      },
    }),
    {
      name: 'utterlog-admin-auth',
      // v2：旧版把 token 存在 localStorage，升级后只保留 user / isAuthenticated。
      version: 2,
      migrate: (persisted: any) => ({
        user: persisted?.user ?? null,
        isAuthenticated: !!persisted?.isAuthenticated,
      }),
      partialize: (state) => ({
        user: state.user,
        isAuthenticated: state.isAuthenticated,
      }),
    }
  )
);

// Cross-tab sync between the admin SPA's own tabs. `storage` only fires on
// OTHER tabs when the current tab writes localStorage, so there's no loop.
// The key is deliberately not shared with the public site any more.
if (typeof window !== 'undefined') {
  // 旧版本残留在 localStorage 里的 token 字段在页面加载时立刻抹掉。
  try {
    const raw = window.localStorage.getItem('utterlog-admin-auth');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.state && ('accessToken' in parsed.state || 'refreshToken' in parsed.state)) {
        parsed.state = { user: parsed.state.user ?? null, isAuthenticated: !!parsed.state.isAuthenticated };
        parsed.version = 2;
        window.localStorage.setItem('utterlog-admin-auth', JSON.stringify(parsed));
      }
    }
  } catch {}

  window.addEventListener('storage', (e) => {
    if (e.key !== 'utterlog-admin-auth') return;
    try {
      const parsed = e.newValue ? JSON.parse(e.newValue)?.state : null;
      useAuthStore.setState({
        user: parsed?.user ?? null,
        isAuthenticated: !!parsed?.isAuthenticated,
        accessToken: null,
        refreshToken: null,
      });
    } catch {
      useAuthStore.setState({ user: null, accessToken: null, refreshToken: null, isAuthenticated: false });
    }
  });
}

// Theme state and sidebar/music stores were removed (unused since Stage A cleanup).
