import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { runtimePaths } from '../paths';

type StartServer = {
  default?: {
    fetch: (request: Request) => Response | Promise<Response>;
  };
};

let startServerPromise: Promise<StartServer> | null = null;

async function startServer() {
  if (!existsSync(runtimePaths.startServerEntry)) return null;
  startServerPromise ||= import(pathToFileURL(runtimePaths.startServerEntry).href) as Promise<StartServer>;
  const mod = await startServerPromise;
  return mod.default?.fetch ? mod.default : null;
}

export async function preloadStartServer() {
  return Boolean(await startServer());
}

export async function warmStartFrontend(origin: string) {
  const response = await fetch(new URL('/', origin), {
    headers: { 'x-utterlog-warmup': '1' },
    signal: AbortSignal.timeout(15_000),
  });
  await response.arrayBuffer();
  return response.ok;
}

export async function handleStartRequest(request: Request): Promise<Response | null> {
  const method = request.method.toUpperCase();
  const server = await startServer();
  if (!server) return null;

  try {
    const response = await server.fetch(request);
    const headers = new Headers(response.headers);
    if (!headers.has('x-utterlog-renderer')) headers.set('x-utterlog-renderer', 'tanstack-start');
    if (method === 'HEAD') {
      // HEAD discards the body, so cancel SSR work and its lifetime timer.
      void response.body?.cancel().catch((error) => {
        console.warn('TanStack Start HEAD cleanup failed:', method, new URL(request.url).pathname, error);
      });
      return new Response(null, { status: response.status, statusText: response.statusText, headers });
    }
    // 原样返回，不要把 body 重新包一层：
    // 重新包装等于换成新的流，Range 切片的结束位置会丢（只剩起点 → 变成「起点到结尾」）、
    // content-length 也会被丢掉，浏览器就拿不到文件总长（音频 duration=Infinity，
    // 进度条拖不动），流还收不干净（HTTP/2 报 INTERNAL_ERROR）。
    try {
      response.headers.set('x-utterlog-renderer', headers.get('x-utterlog-renderer') as string);
      if (response.headers.get('x-utterlog-renderer')) return response;
    } catch {
      // headers 不可变（来自 fetch 的响应）时只能退回重新包装
    }
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  } catch (error) {
    console.error('TanStack Start render error:', method, new URL(request.url).pathname, error);
    return null;
  }
}
