import { useAuthStore } from './store';

/**
 * 前台 API 客户端。
 *
 * 以前这里用的是 axios，整包进了首屏主 chunk（axios 自身约 5 万字节，
 * 占主 chunk 的一成）。而这个封装真正做的事很少：拼 baseURL、带令牌、
 * 401 时刷一次令牌再重试、返回响应体。这四件事用 fetch 写几十行就够，
 * 省下的字节是实打实的首屏下载量。
 *
 * 错误对象的形状保持与 axios 一致（`error.response.status` /
 * `error.response.data`）—— 十几处调用方是这么读错误信息的，改形状等于
 * 把评论提交、登录、验证码这些提示全弄坏。
 */

type QueryValue = string | number | boolean | null | undefined;

type RequestConfig = {
  params?: Record<string, QueryValue>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  timeout?: number;
  /** 内部用：标记已经重试过，避免刷新令牌之后再次 401 时无限递归。 */
  _retry?: boolean;
};

const BASE_URL = '/api/v1';
const DEFAULT_TIMEOUT_MS = 30_000;

export type ApiError = {
  message: string;
  status: number;
  data: any;
  response: { status: number; data: any; headers: Headers };
};

function buildUrl(path: string, params?: Record<string, QueryValue>) {
  const search = new URLSearchParams();
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null) continue;
      search.set(key, String(value));
    }
  }
  const query = search.toString();
  const base = `${BASE_URL}${path}`;
  if (!query) return base;
  // 路径本身可能已经带了查询串（拼筛选条件的地方会这么写）。
  return base.includes('?') ? `${base}&${query}` : `${base}?${query}`;
}

async function parseBody(response: Response) {
  const text = await response.text().catch(() => '');
  if (!text) return '';
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function errorMessage(data: any) {
  return data?.error?.message || data?.message || '';
}

function createApiError(status: number, data: any): ApiError {
  const message = errorMessage(data) || `请求失败（${status}）`;
  return {
    message,
    status,
    data,
    response: { status, data, headers: new Headers() },
  };
}

/**
 * 用刷新令牌换一个新的访问令牌。
 *
 * 失败返回 null —— 调用方据此登出。这里刻意不走 api 自己：刷新请求本身
 * 也可能 401，如果走 api 就会触发「刷新 → 401 → 再刷新」的循环。
 */
async function refreshAccessToken(): Promise<string | null> {
  const refreshToken = useAuthStore.getState().refreshToken;
  if (!refreshToken) return null;
  try {
    const response = await fetch(`${BASE_URL}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    if (!response.ok) return null;
    const body = await parseBody(response);
    const tokens = body?.data;
    if (!tokens?.access_token) return null;
    useAuthStore.getState().setTokens(tokens.access_token, tokens.refresh_token);
    return tokens.access_token as string;
  } catch {
    return null;
  }
}

async function request<T = any>(
  method: string,
  path: string,
  body?: any,
  config: RequestConfig = {},
): Promise<T> {
  const headers: Record<string, string> = { ...(config.headers || {}) };
  const token = useAuthStore.getState().accessToken;
  if (token && !headers.Authorization && !headers.authorization) {
    headers.Authorization = `Bearer ${token}`;
  }

  let payload: BodyInit | undefined;
  if (body instanceof FormData) {
    // multipart 的 boundary 必须由浏览器自己生成。手动写死
    // `Content-Type: multipart/form-data` 会丢掉 boundary，服务端解析不了
    // —— 所以这里要把调用方显式传的那个头删掉。
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'content-type') delete headers[key];
    }
    payload = body;
  } else if (body !== undefined) {
    if (!headers['Content-Type'] && !headers['content-type']) {
      headers['Content-Type'] = 'application/json';
    }
    payload = JSON.stringify(body);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeout ?? DEFAULT_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(buildUrl(path, config.params), {
      method,
      headers,
      body: payload,
      signal: config.signal ?? controller.signal,
      credentials: 'same-origin',
    });
  } catch (error) {
    // 网络层失败（断网、被拦、超时）没有响应体可包，按 axios 的老样子给一个
    // 带 response 的错误对象，调用方读 `error.response.data` 不会炸。
    const reason = (error as Error)?.message || '网络请求失败';
    const apiError = createApiError(0, null);
    apiError.message = reason;
    throw apiError;
  } finally {
    clearTimeout(timer);
  }

  const data = await parseBody(response);

  if (!response.ok) {
    if (response.status === 401 && !config._retry) {
      try {
        const accessToken = await refreshAccessToken();
        if (!accessToken) throw new Error('No refresh token');
        return await request<T>(method, path, body, {
          ...config,
          _retry: true,
          headers: { ...(config.headers || {}), Authorization: `Bearer ${accessToken}` },
        });
      } catch {
        useAuthStore.getState().logout();
        if (typeof window !== 'undefined' && window.location.pathname.startsWith('/admin')) {
          window.location.href = '/admin/login';
        }
      }
    }
    throw createApiError(response.status, data);
  }

  return data as T;
}

const api = {
  get: <T = any>(path: string, config?: RequestConfig) => request<T>('GET', path, undefined, config),
  post: <T = any>(path: string, body?: any, config?: RequestConfig) => request<T>('POST', path, body, config),
  put: <T = any>(path: string, body?: any, config?: RequestConfig) => request<T>('PUT', path, body, config),
  delete: <T = any>(path: string, config?: RequestConfig) => request<T>('DELETE', path, undefined, config),
};

// Auth API
export const authApi = {
  login: (email: string, password: string) =>
    api.post('/auth/login', { email, password }),
  // 显式带上令牌。
  //
  // 登出是先清本地令牌、再发请求的；请求拦截那一步读到的令牌可能已经是空，
  // 于是请求不带 Authorization —— 服务端收不到、不会把令牌版本 +1，
  // 「登出」就只是个界面动作。把令牌直接挂到这次请求上，服务端才真的收得到。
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
  forgotPassword: (email: string) => api.post('/auth/forgot-password', { email }),
  resetPassword: (token: string, newPassword: string) =>
    api.post('/auth/reset-password', { token, new_password: newPassword }),
};

// Media API
export const mediaApi = {
  upload: (file: File, folder?: string) => {
    const formData = new FormData();
    formData.append('file', file);
    if (folder) formData.append('folder', folder);
    return api.post('/media/upload', formData);
  },
  downloadUrl: (url: string, folder?: string, name?: string) =>
    api.post('/media/download-url', { url, folder, name }),
  list: () => api.get('/media'),
  delete: (id: number) => api.delete(`/media/${id}`),
};

// Moments API
export const momentsApi = {
  list: (params?: any) => api.get('/moments', { params }),
  get: (id: number) => api.get(`/moments/${id}`),
  create: (data: any) => api.post('/moments', data),
  update: (id: number, data: any) => api.put(`/moments/${id}`, data),
  delete: (id: number) => api.delete(`/moments/${id}`),
  toggleLike: (id: number) => api.post(`/moments/${id}/like`),
  recentTags: (limit = 8) => api.get('/moments/recent-tags', { params: { limit } }),
  comments: (id: number) => api.get(`/moments/${id}/comments`),
  addComment: (id: number, data: any) => api.post(`/moments/${id}/comments`, data),
};

export const geoApi = {
  reverse: (lat: number, lng: number) => api.get('/location/reverse', { params: { lat, lng } }),
};
export default api;
