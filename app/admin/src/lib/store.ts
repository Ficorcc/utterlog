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

// 令牌只放在 localStorage 里，不再往 document.cookie 抄一份。
//
// 以前会写一个 utterlog_access_token 的 Cookie —— 没有 HttpOnly、没有 Secure，
// 任何一段同源脚本都能读到。但服务端从头到尾没读过这个 Cookie（全仓库只有
// 这两处写、没有一处读），所以它纯粹是多开了一条泄露路径：XSS 或者同域下的
// 别的脚本，拿到 Cookie 就能直接读出令牌。去掉它不损失任何功能。
//
// 令牌本身在 localStorage 里仍然能被 XSS 读到 —— 彻底解决要换成 HttpOnly
// 会话 Cookie，那会牵动整套鉴权（CSRF、跨标签页同步、前台与后台共站）。
// 现在这一层由「服务端吊销」兜底：登出、改密码之后，令牌版本 +1，
// 之前签发的令牌全部作废（见 backend/services/auth.ts 的 logoutSession）。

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
  setAuth: (user: User, accessToken: string, refreshToken?: string) => void;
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

          const { user, access_token, refresh_token } = data;
          set({
            user,
            accessToken: access_token,
            refreshToken: refresh_token,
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
          const { user, access_token, refresh_token } = response.data;
          set({
            user,
            accessToken: access_token,
            refreshToken: refresh_token,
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
        const token = get().accessToken;
        // 登出请求失败意味着服务端没有把令牌版本 +1，本地清掉的只是界面状态，
        // 那把令牌在有效期内仍然能用。必须告诉用户，不能装作已经登出。
        authApi.logout(token).catch((error) => {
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

      setAuth: (user: User, accessToken: string, refreshToken?: string) => {
        set({ user, accessToken, refreshToken: refreshToken ?? null, isAuthenticated: true });
      },

      checkAuth: async () => {
        const { accessToken } = get();
        if (!accessToken) return false;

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
      // 后台令牌单独一个键：原来前台站点与后台 SPA 共用 'auth-storage'，
      // 于是公开站点上的任意脚本（自定义 head 代码、插件 hook、未净化 SVG）
      // 只要 localStorage.getItem('auth-storage') 就能拿走后台的 refresh token
      // （30 天有效）。后台是公开站点的一部分，这个键必须分开。
      name: 'utterlog-admin-auth',
      partialize: (state) => ({
        user: state.user,
        accessToken: state.accessToken,
        refreshToken: state.refreshToken,
        isAuthenticated: state.isAuthenticated,
      }),
    }
  )
);

// Cross-tab sync between the admin SPA's own tabs. `storage` only fires on
// OTHER tabs when the current tab writes localStorage, so there's no loop.
// The key is deliberately not shared with the public site any more.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== 'utterlog-admin-auth') return;
    try {
      const parsed = e.newValue ? JSON.parse(e.newValue)?.state : null;
      if (!parsed || !parsed.accessToken) {
        useAuthStore.setState({ user: null, accessToken: null, refreshToken: null, isAuthenticated: false });
      } else {
        useAuthStore.setState({
          user: parsed.user ?? null,
          accessToken: parsed.accessToken ?? null,
          refreshToken: parsed.refreshToken ?? null,
          isAuthenticated: !!parsed.isAuthenticated,
        });
      }
    } catch {
      useAuthStore.setState({ user: null, accessToken: null, refreshToken: null, isAuthenticated: false });
    }
  });
}

// Theme state and sidebar/music stores were removed (unused since Stage A cleanup).
