import axios, { AxiosError, AxiosInstance } from 'axios';
import toast from 'react-hot-toast';
import { useAuthStore } from './store';

const api: AxiosInstance = axios.create({
  baseURL: '/api/v1',
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 30000,
});

let refreshRequest: Promise<string> | null = null;

function refreshAccessToken() {
  if (refreshRequest) return refreshRequest;

  refreshRequest = (async () => {
    const refreshToken = useAuthStore.getState().refreshToken;
    if (!refreshToken) throw new Error('No refresh token');

    const response = await axios.post('/api/v1/auth/refresh', {
      refresh_token: refreshToken,
    });
    const { access_token, refresh_token } = response.data.data;
    useAuthStore.getState().setTokens(access_token, refresh_token);
    return access_token as string;
  })().finally(() => {
    refreshRequest = null;
  });

  return refreshRequest;
}

// Request interceptor
api.interceptors.request.use(
  (config) => {
    const token = useAuthStore.getState().accessToken;
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Response interceptor
api.interceptors.response.use(
  (response) => response.data,
  async (error: AxiosError) => {
    const originalRequest = error.config as typeof error.config & { _retry?: boolean };

    // Authentication actions must surface their own errors. Other protected
    // requests share one refresh operation when several fail together.
    const url = (originalRequest?.url || '').toLowerCase();
    const isAuthRequest =
      url.startsWith('/auth/login') ||
      url.startsWith('/auth/refresh') ||
      url.startsWith('/auth/logout') ||
      url.startsWith('/auth/totp/validate') ||
      url.startsWith('/auth/passkey/');

    if (error.response?.status === 401 && originalRequest && !originalRequest._retry && !isAuthRequest) {
      originalRequest._retry = true;

      try {
        const accessToken = await refreshAccessToken();
        originalRequest.headers.Authorization = `Bearer ${accessToken}`;
        return api(originalRequest);
      } catch {
        useAuthStore.getState().clearSession();
        if (typeof window !== 'undefined' && window.location.pathname !== '/admin/login') {
          window.location.replace('/admin/login');
        }
        return Promise.reject(error);
      }
    }

    return Promise.reject(error);
  }
);

// ---------------------------------------------------------------------------
// 列表接口的统一分页约定
//
// 后端所有列表接口都接受 page + per_page，返回同一个信封：
//   { success, data: [...], meta: { total, page, per_page, total_pages, has_more } }
// per_page 的服务端上限是 500。以前后台一上来就 per_page=500 拉全量，
// 真实条数超过 500 时会被静默截断 —— 管理员看不到「还有更多」。
// 现在统一走服务端分页，页面上显示总数与当前区间，翻页能看全。
// ---------------------------------------------------------------------------

export const ADMIN_LIST_PAGE_SIZE = 20;

export interface AdminListParams {
  page?: number;
  per_page?: number;
  [key: string]: unknown;
}

export interface AdminListResult<T = any> {
  rows: T[];
  total: number;
  page: number;
  perPage: number;
  totalPages: number;
}

/** 组装列表请求参数：默认第一页 + 每页 ADMIN_LIST_PAGE_SIZE 条，调用方可覆盖。 */
export function listParams<T extends Record<string, any>>(params?: T) {
  const merged: Record<string, any> = { page: 1, per_page: ADMIN_LIST_PAGE_SIZE, ...(params || {}) };
  // 显式传 undefined 的字段直接丢掉 —— 否则会把默认值覆盖成 undefined。
  Object.keys(merged).forEach((key) => {
    if (merged[key] === undefined) delete merged[key];
  });
  return merged;
}

/** 读后端的分页信封。data 正常就是数组，少数接口裹了一层，这里一并兼容。 */
export function readListResult<T = any>(response: any): AdminListResult<T> {
  const payload = response?.data;
  const rows: T[] = Array.isArray(payload)
    ? payload
    : (payload?.items || payload?.posts || payload?.files || payload?.photos || payload?.albums || []);
  const meta = response?.meta || {};
  const perPage = Number(meta.per_page) || ADMIN_LIST_PAGE_SIZE;
  const total = Number(meta.total ?? rows.length) || 0;
  return {
    rows,
    total,
    page: Number(meta.page) || 1,
    perPage,
    totalPages: Number(meta.total_pages) || Math.max(1, Math.ceil(total / perPage)),
  };
}

// Auth API
export const authApi = {
  login: (email: string, password: string) =>
    api.post('/auth/login', { email, password }),
  // 显式带上令牌。
  //
  // 请求拦截器是异步执行的：等它跑到时，本地令牌可能已经被登出流程清掉了
  // （登出是先清本地、再发请求）。拦截器读不到令牌 → 请求不带 Authorization
  // → 服务端收不到、不会把令牌版本 +1 → 「登出」只是个界面动作。
  // 把令牌直接挂到这次请求上，服务端才真的收得到。
  logout: (accessToken?: string | null) =>
    api.post('/auth/logout', {}, {
      headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
    }),
  refresh: () => api.post('/auth/refresh'),
  me: () => api.get('/auth/me'),
  validate2FA: (tempToken: string, code: string) =>
    api.post('/auth/totp/validate', { temp_token: tempToken, code }),
  totpSetup: () => api.post('/auth/totp/setup'),
  totpVerify: (code: string) => api.post('/auth/totp/verify', { code }),
  totpDisable: (password: string, code: string) =>
    api.post('/auth/totp/disable', { password, code }),
  passkeyRegisterBegin: () => api.post('/auth/passkey/register/begin'),
  passkeyRegisterFinish: (data: any, sessionId: string) =>
    api.post('/auth/passkey/register/finish', data, { headers: { 'X-WebAuthn-Session': sessionId } }),
  passkeyLoginBegin: () => api.post('/auth/passkey/login/begin'),
  passkeyLoginFinish: (data: any, sessionId: string) =>
    api.post('/auth/passkey/login/finish', data, { headers: { 'X-WebAuthn-Session': sessionId } }),
  passkeyAvailable: () => api.get('/auth/passkey/available'),
  forgotPassword: (email: string) => api.post('/auth/forgot-password', { email }),
  resetPassword: (token: string, newPassword: string) =>
    api.post('/auth/reset-password', { token, new_password: newPassword }),
};

// Posts API
export const postsApi = {
  // type 用来按 ul_posts.type 过滤（'post' / 'video' / ...）。空 / 不传 = 全部。
  list: (params?: { page?: number; limit?: number; per_page?: number; status?: string; search?: string; type?: string }) =>
    api.get('/posts', { params }),
  get: (id: number) => api.get(`/posts/${id}`),
  create: (data: any) => api.post('/posts', data),
  update: (id: number, data: any) => api.put(`/posts/${id}`, data),
  delete: (id: number) => api.delete(`/posts/${id}`),
};

// Categories / Tags — 后台的管理页走服务端分页，页面上能看到总数并翻页。
// 从 WordPress 导入的标签动辄上百条，一页拉不下，必须分页。
export const categoriesApi = {
  list: (params?: AdminListParams) => api.get('/categories', { params: listParams(params) }),
  create: (data: any) => api.post('/categories', data),
  update: (id: number, data: any) => api.put(`/categories/${id}`, data),
  delete: (id: number) => api.delete(`/categories/${id}`),
};

export const tagsApi = {
  list: (params?: { page?: number; limit?: number; per_page?: number; search?: string }) => {
    const { limit, per_page, ...rest } = params || {};
    return api.get('/tags', { params: listParams({ include_empty: true, ...rest, per_page: per_page ?? limit }) });
  },
  create: (data: any) => api.post('/tags', data),
  update: (id: number, data: any) => api.put(`/tags/${id}`, data),
  delete: (id: number) => api.delete(`/tags/${id}`),
};

// Comments API
// 说说评论（独立表，与文章评论分离）：博主凭邮箱免登录识别
export const momentCommentsApi = {
  list: (params?: { page?: number; per_page?: number; search?: string; status?: string }) =>
    api.get('/moment-comments', { params }),
  // 改内容 / 昵称 / 邮箱 / 网址 / 状态
  update: (id: number, data: any) => api.put(`/moment-comments/${id}`, data),
  // 通过（置为 approved，前台立刻可见并计入评论数）
  approve: (id: number) => api.patch(`/moment-comments/${id}`),
  // 博主回复：新增一条 is_admin 的评论
  reply: (id: number, content: string) => api.post(`/moment-comments/${id}/reply`, { content }),
  delete: (id: number) => api.delete(`/moment-comments/${id}`),
};

export const commentsApi = {
  list: (params?: { page?: number; per_page?: number; status?: string; post_id?: number; user_id?: number; search?: string }) =>
    api.get('/comments', { params }),
  update: (id: number, data: any) => api.put(`/comments/${id}`, data),
  approve: (id: number) => api.patch(`/comments/${id}/approve`),
  delete: (id: number) => api.delete(`/comments/${id}`),
  reply: (id: number, content: string) => api.post(`/comments/${id}/reply`, { content }),
  batch: (ids: number[], action: 'approve' | 'delete' | 'spam' | 'trash') =>
    api.post('/comments/batch', { ids, action }),
  emptyTrash: () => api.post('/comments/batch', { action: 'delete', all: true, status: 'trash' }),
};

// Links API — 友链页要按分组管理（分组 tab、分组计数、整组改名），
// 这些都依赖完整的一份数据，所以这里仍然一次拉满服务端允许的上限。
// 列表本身不做服务端分页，页面上会显示真实总数，被截断时给出提示。
export const linksApi = {
  list: (params?: { status?: number | string; page?: number; per_page?: number }) =>
    api.get('/links', { params: { per_page: 500, ...(params || {}) } }),
  create: (data: any) => api.post('/links', data),
  update: (id: number, data: any) => api.put(`/links/${id}`, data),
  delete: (id: number) => api.delete(`/links/${id}`),
};

// Media API
export const mediaApi = {
  upload: (file: File, folder?: string) => {
    const formData = new FormData();
    formData.append('file', file);
    if (folder) formData.append('folder', folder);
    return api.post('/media/upload', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },
  downloadUrl: (url: string, folder?: string, name?: string) =>
    api.post('/media/download-url', { url, folder, name }),
  list: (params?: { page?: number; per_page?: number; category?: string; exclude_category?: string }) =>
    api.get('/media', { params: listParams(params) }),
  delete: (id: number) => api.delete(`/media/${id}`),
};

// Revalidate frontend cache (called after settings/theme/plugin changes).
//
// 前台公开页面带短缓存（Cache-Control max-age=300），后台改完设置后要把
// 这些页面的缓存刷一遍，否则站长会看到「保存了但前台没变」。
//
// paths 列的是真正依赖站点设置的公开页面 —— 与后端公开可缓存页面那份名单
// 一致（首页 / 关于 / 归档 / 说说 / 足迹 / 相册 / 影音 / 图书 / 好物 / 游戏 /
// 友链 / 订阅 / 分类 / 标签 / 朋友圈 / Coding / 面板），外加自定义页、
// 分类归档、标签归档、日期归档、影视详情这几段前缀。只刷 '/' 和 '/about'
// 的话，改了导航、页脚、主题色之后其它页面还是旧的。
//
// tags 让服务端丢掉对应的进程内临时缓存；设置项本身的缓存由后端写库后清掉。
const REVALIDATE_PATHS = [
  '/', '/about', '/archives', '/moments', '/footprints', '/albums', '/music',
  '/movies', '/films', '/books', '/goods', '/games', '/links', '/feeds',
  '/categories', '/tags', '/friends', '/coding', '/dashboard',
  '/page/', '/categories/', '/tags/', '/date/', '/films/',
];

/**
 * 让前台缓存失效。
 *
 * 失败必须让用户看见：设置已经写进库了，但前台还拿着旧缓存，站长会以为
 * 「保存没生效」而反复改。这里走后台统一的 toast 提示，把后端给的原因带回来。
 */
async function revalidateCache(): Promise<void> {
  const token = useAuthStore.getState().accessToken;
  try {
    const response = await fetch('/api/revalidate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ paths: REVALIDATE_PATHS, tags: ['options'] }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new Error(body?.error?.message || `HTTP ${response.status}`);
    }
  } catch (error: any) {
    const reason = error?.response?.data?.error?.message || error?.message || '未知错误';
    toast.error(`前台缓存刷新失败：${reason}`);
  }
}


// Options API
let optionsCache: any | null = null;
let optionsRequest: Promise<any> | null = null;

function invalidateOptionsCache() {
  optionsCache = null;
}

export const optionsApi = {
  // 后台读整张 settings 表走管理员接口：公开的 GET /api/v1/options 只返回
  // 前台真的读到的那些键（允许名单），后台设置页要回填全部设置项。
  list: () => {
    if (optionsCache) return Promise.resolve(optionsCache);
    if (optionsRequest) return optionsRequest;
    optionsRequest = api.get('/admin/options').then((response) => {
      optionsCache = response;
      return response;
    }).finally(() => {
      optionsRequest = null;
    });
    return optionsRequest;
  },
  get: async (name: string) => {
    const r: any = await optionsApi.list();
    const data = r.data || r;
    return { data: { value: data[name] } };
  },
  update: async (name: string, value: any) => {
    const r = await api.put('/options', { [name]: value });
    invalidateOptionsCache();
    await revalidateCache();
    return r;
  },
  updateMany: async (data: Record<string, any>) => {
    const r = await api.put('/options', data);
    invalidateOptionsCache();
    await revalidateCache();
    return r;
  },
};

// Moments API
export const momentsApi = {
  list: (params?: AdminListParams) => api.get('/moments', { params: listParams(params) }),
  get: (id: number) => api.get(`/moments/${id}`),
  create: (data: any) => api.post('/moments', data),
  update: (id: number, data: any) => api.put(`/moments/${id}`, data),
  delete: (id: number) => api.delete(`/moments/${id}`),
};

// Reverse geocoding — single source of truth, shared with the public web
// (app/web/lib/api.ts geoApi.reverse). Backend tries Mapbox → Amap → Tencent
// and returns city-level granularity ({location, city, region, country}),
// never street/POI level. Both admin and frontend MUST use this endpoint
// so the location stored on a moment is consistent regardless of where
// it was published from.
export const geoApi = {
  reverse: (lat: number, lng: number) => api.get('/location/reverse', { params: { lat, lng } }),
};

// Music API
export const musicApi = {
  list: (params?: AdminListParams) => api.get('/music', { params: listParams(params) }),
  get: (id: number) => api.get(`/music/${id}`),
  create: (data: any) => api.post('/music', data),
  update: (id: number, data: any) => api.put(`/music/${id}`, data),
  delete: (id: number) => api.delete(`/music/${id}`),
};

// Movies API
export const moviesApi = {
  list: (params?: AdminListParams) => api.get('/movies', { params: listParams(params) }),
  get: (id: number) => api.get(`/movies/${id}`),
  create: (data: any) => api.post('/movies', data),
  update: (id: number, data: any) => api.put(`/movies/${id}`, data),
  delete: (id: number) => api.delete(`/movies/${id}`),
};

// Books API
export const booksApi = {
  list: (params?: AdminListParams) => api.get('/books', { params: listParams(params) }),
  get: (id: number) => api.get(`/books/${id}`),
  create: (data: any) => api.post('/books', data),
  update: (id: number, data: any) => api.put(`/books/${id}`, data),
  delete: (id: number) => api.delete(`/books/${id}`),
};

// Videos API
export const videosApi = {
  list: (params?: AdminListParams) => api.get('/videos', { params: listParams(params) }),
  get: (id: number) => api.get(`/videos/${id}`),
  create: (data: any) => api.post('/videos', data),
  update: (id: number, data: any) => api.put(`/videos/${id}`, data),
  delete: (id: number) => api.delete(`/videos/${id}`),
};

// Games API
export const gamesApi = {
  list: (params?: AdminListParams) => api.get('/games', { params: listParams(params) }),
  get: (id: number) => api.get(`/games/${id}`),
  create: (data: any) => api.post('/games', data),
  update: (id: number, data: any) => api.put(`/games/${id}`, data),
  delete: (id: number) => api.delete(`/games/${id}`),
};

// Goods API
export const goodsApi = {
  list: (params?: AdminListParams) => api.get('/goods', { params: listParams(params) }),
  get: (id: number) => api.get(`/goods/${id}`),
  create: (data: any) => api.post('/goods', data),
  update: (id: number, data: any) => api.put(`/goods/${id}`, data),
  delete: (id: number) => api.delete(`/goods/${id}`),
};

// Playlists API
export const playlistsApi = {
  list: (params?: AdminListParams) => api.get('/playlists', { params: listParams(params) }),
  get: (id: number) => api.get(`/playlists/${id}`),
  create: (data: any) => api.post("/playlists", data),
  update: (id: number, data: any) => api.put(`/playlists/${id}`, data),
  delete: (id: number) => api.delete(`/playlists/${id}`),
  addSong: (id: number, musicId: number) => api.post(`/playlists/${id}/songs`, { music_id: musicId }),
  removeSong: (id: number, musicId: number) => api.delete(`/playlists/${id}/songs`, { data: { music_id: musicId } }),
  import: (server: string, playlistId: string, title: string) => api.post("/playlists/import", { server, playlist_id: playlistId, title }),
};

// Extension (Themes / Plugins) API
export interface ExtensionManifest {
  id: string;
  name: string;
  version: string;
  author?: string;
  description?: string;
  homepage?: string;
  kind: 'theme' | 'plugin';
  builtin?: boolean;
  supported?: boolean;
  enabled: boolean;
  preview?: string;
  menuPositions?: { key: string; label: string; description?: string }[];
  menu_positions?: { key: string; label: string; description?: string }[];
  // 主题声明它在后台「主题」页要展示哪几个自定义 panel tab。空数组 →
  // 只显示「主题」「菜单」两个通用 tab。允许的 key：
  //   profile_card / header_buttons / footer_icons
  adminPanels?: string[];
  admin_panels?: string[];
}

/** Azure 可选的配色（与 @shared/blog-theme 的 BlogThemeAccent 保持一致） */
export type AzureAccent = 'blue' | 'red' | 'green' | 'gray';

export const themesApi = {
  list: () => api.get<{ themes: ExtensionManifest[]; active: string; azure_accent?: AzureAccent; requested?: string }>('/themes'),
  activate: (id: string, body?: { accent?: AzureAccent }) => api.post(`/themes/${id}/activate`, body || {}),
  remove: (id: string) => api.delete(`/themes/${id}`),
  /* 上游 v3.0.0 把后台的主题/插件 zip 上传入口下掉了，但后端
     POST /api/v1/themes/upload 与 /api/v1/plugins/upload 仍在，
     本站仍需要这个主题 zip 上传入口，所以把方法与后台入口都保留回来。 */
  upload: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return api.post('/themes/upload', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
  },
};

export const pluginsApi = {
  list: () => api.get<{ plugins: ExtensionManifest[]; active: string[] }>('/plugins'),
  activate: (id: string) => api.post(`/plugins/${id}/activate`),
  deactivate: (id: string) => api.post(`/plugins/${id}/deactivate`),
  remove: (id: string) => api.delete(`/plugins/${id}`),
  upload: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return api.post('/plugins/upload', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
  },
};

export default api;
