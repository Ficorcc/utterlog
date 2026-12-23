import { createFileRoute } from '@tanstack/react-router';
import { join } from 'node:path';
import { config } from '@backend/config';
import { runtimePaths } from '@backend/paths';
import { resolveThemeAssetPath } from '@backend/theme-assets';
import { fileResponse, safeJoin } from '@backend/static/response';

// 主题资源走这个路由动态返回（为了同时覆盖运行时上传的 content/themes）。
// 缓存头分工（避免与 Caddy 重复下发两条冲突的 Cache-Control）：
//   · 带 ?v= 的（document.ts 会拼主题版本号）是内容寻址 URL，由这里发 1 年 immutable；
//     Caddy 的 @static_themes 已排除带 v= 的请求，不再叠加第二条头。
//   · 其余资源由 Caddy 的 @static_themes 统一发 7 天 + 1 天 SWR，
//     这里不重复设置（PageSpeed 实测此前图片TTL被双头压成 1 天，白耗 36KB）。
function themeCacheControl(request: Request) {
  try {
    if (new URL(request.url).searchParams.has('v')) {
      return 'public, max-age=31536000, immutable';
    }
  } catch {
    // 畸形 URL 交给反代兜底
  }
  return null;
}

async function themeResponse(request: Request, splat: string) {
  const slash = splat.indexOf('/');
  const themeId = slash >= 0 ? splat.slice(0, slash) : splat;
  const filename = slash >= 0 ? splat.slice(slash + 1) : '';
  if (!themeId || !filename) return new Response('Not Found', { status: 404 });

  const acceptEncoding = request.headers.get('accept-encoding') || '';
  const resolved = resolveThemeAssetPath(themeId, filename);
  const runtime = safeJoin(join(config.contentDir, 'themes'), splat);
  const builtin = safeJoin(runtimePaths.builtinPublicThemesDir, splat);
  const response = (resolved && await fileResponse(resolved, acceptEncoding))
    || await fileResponse(runtime, acceptEncoding)
    || await fileResponse(builtin, acceptEncoding);
  if (!response) return new Response('Not Found', { status: 404 });

  const headers = new Headers(response.headers);
  const cacheControl = themeCacheControl(request);
  if (cacheControl) headers.set('cache-control', cacheControl);
  if (request.method === 'HEAD') return new Response(null, { status: response.status, headers });
  return new Response(response.body, { status: response.status, headers });
}

export const Route = createFileRoute('/themes/$')({
  server: {
    handlers: {
      GET: ({ request, params }) => themeResponse(request, String(params._splat || '')),
      HEAD: ({ request, params }) => themeResponse(request, String(params._splat || '')),
    },
  },
});
