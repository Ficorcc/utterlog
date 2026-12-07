import { createFileRoute } from '@tanstack/react-router';
import { config } from '@backend/config';
import { fileResponse, safeJoin } from '@backend/static/response';

async function uploadResponse(request: Request, splat: string) {
  if (!splat) return new Response('Not Found', { status: 404 });
  const response = await fileResponse(
    safeJoin(config.uploadDir, splat),
    request.headers.get('accept-encoding') || '',
    request.headers.get('range') || '',
  );
  if (!response) return new Response('Not Found', { status: 404 });
  if (request.method === 'HEAD') {
    const headers = new Headers(response.headers);
    return new Response(null, { status: response.status, headers });
  }
  // 必须原样返回：把 response.body 重新包一层会变成普通流，
  // Range 切片会丢掉结束位置（只保留起点 → 返回整段剩余内容），
  // content-length 也一起丢掉（浏览器就拿不到总长 → 音频 duration=Infinity）。
  return response;
}

export const Route = createFileRoute('/uploads/$')({
  server: {
    handlers: {
      GET: ({ request, params }) => uploadResponse(request, String(params._splat || '')),
      HEAD: ({ request, params }) => uploadResponse(request, String(params._splat || '')),
    },
  },
});
