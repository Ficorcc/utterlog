import { config } from '@backend/config';
import { fileResponse, safeJoin } from '@backend/static/response';

const UPLOAD_PREFIX = '/uploads/';

/**
 * 上传文件（图片 / 音频 / 视频 / 附件）的直接下发。
 *
 * 这个函数同时被两处调用：
 *   ① TanStack 路由 /uploads/$（SSR 管线内）
 *   ② Bun.serve 的 /uploads/ 快速通道（绕开 SSR 管线）
 *
 * 之所以要有 ②：媒体文件不该走 SSR 管线 —— 管线里对响应 body 做的重新包装
 * 会丢掉 Range 切片的结束位置与 content-length（浏览器拿不到文件总长 →
 * 音频 duration=Infinity → 进度条拖不动），流也收不干净。
 *
 * 返回 null 表示「这个路径没有对应文件」，由调用方决定回退还是 404。
 */
export async function uploadsResponse(request: Request, pathname: string): Promise<Response | null> {
  const splat = pathname.startsWith(UPLOAD_PREFIX) ? pathname.slice(UPLOAD_PREFIX.length) : '';
  if (!splat) return null;

  const response = await fileResponse(
    safeJoin(config.uploadDir, splat),
    request.headers.get('accept-encoding') || '',
    request.headers.get('range') || '',
  );
  if (!response) return null;

  if (request.method === 'HEAD') {
    const headers = new Headers(response.headers);
    return new Response(null, { status: response.status, headers });
  }
  // 原样返回：body 与 headers 都原样保留，Range 切片与 content-length 才不会丢
  return response;
}
