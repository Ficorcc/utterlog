import { create } from 'zustand';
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
// 写、没有一处读），所以它纯粹是多开了一条泄露路径：XSS 或者同域下的别的
// 脚本，拿到 Cookie 就能直接读出令牌。去掉它不损失任何功能。
//
// 令牌本身在 localStorage 里仍然能被 XSS 读到 —— 彻底解决要换成 HttpOnly
// 会话 Cookie，那会牵动整套鉴权。现在这一层由「服务端吊销」兜底：登出、
// 改密码之后令牌版本 +1，之前签发的令牌全部作废。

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

      logout: () => {
        // 关键：先把令牌**取出来**显式挂到登出请求上。
        //
        // axios 的请求拦截器是异步执行的，等它跑到时下面那行 set 已经把
        // accessToken 清成 null 了 —— 请求不带 Authorization，服务端收到
        // 401、不会把令牌版本 +1，.catch(() => {}) 又把错误吞掉。「登出」
        // 于是又变回纯粹的界面动作：别人捡到那把令牌照样能用满 30 天。
        const token = get().accessToken;
        authApi.logout(token).catch(() => {});
        set({
          user: null,
          accessToken: null,
          refreshToken: null,
          isAuthenticated: false,
        });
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
      name: 'auth-storage',
      partialize: (state) => ({
        user: state.user,
        accessToken: state.accessToken,
        refreshToken: state.refreshToken,
        isAuthenticated: state.isAuthenticated,
      }),
    }
  )
);

// Cross-tab sync between this site's own tabs. `storage` fires only on OTHER
// tabs. The key is deliberately not shared with the admin SPA any more:
// that one holds admin tokens, and the public site is not a place where
// admin credentials should be reachable from.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== 'auth-storage') return;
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

// Theme state
export type Theme = 'steel' | 'blue' | 'green' | 'mint' | 'claude' | 'ocean' | 'dark';

interface ThemeState {
  theme: Theme;
  setTheme: (t: Theme) => void;
}

// Color themes for the admin/dashboard color tokens. The active value
// is written to <html data-color="..."> — separate from data-theme
// which holds the blog theme name (Utterlog/Azure/Chred/Flux) and is
// server-rendered by the TanStack Start root route. Two attributes, two concerns.

export const useThemeStore = create<ThemeState>()(
  persist(
    (set) => ({
      theme: 'steel',
      setTheme: (theme: Theme) => {
        if (typeof document !== 'undefined') {
          document.documentElement.dataset.color = theme;
        }
        set({ theme });
      },
    }),
    {
      name: 'utterlog-theme',
      skipHydration: true,
      onRehydrateStorage: () => (state) => {
        if (state?.theme && typeof document !== 'undefined') {
          document.documentElement.dataset.color = state.theme;
        }
      },
    }
  )
);

// Global music player state
export interface GlobalSong {
  id: string; title: string; artist: string; cover: string; url: string;
  server: string; pic_id?: string; url_id?: string; lyric_id?: string;
}

interface MusicPlayerState {
  playlist: GlobalSong[];
  idx: number;
  playing: boolean;
  visible: boolean; // mini player visibility
  setPlaylist: (songs: GlobalSong[], startIdx?: number) => void;
  setIdx: (i: number) => void;
  setPlaying: (p: boolean) => void;
  show: () => void;
  hide: () => void;
}

export const useMusicStore = create<MusicPlayerState>((set) => ({
  playlist: [],
  idx: 0,
  playing: false,
  visible: false,
  setPlaylist: (songs, startIdx = 0) => set({ playlist: songs, idx: startIdx, visible: true }),
  setIdx: (i) => set({ idx: i }),
  setPlaying: (p) => set({ playing: p }),
  show: () => set({ visible: true }),
  hide: () => set({ visible: false, playing: false }),
}));
