import { createFileRoute } from '@tanstack/react-router';
import { ImportSyncServiceError, syncJobStatusPayload } from '@backend/routes/compat';
import { apiFail, apiOk } from '../../../../../../../server/http';

/**
 * 轮询 job 状态要带同步站点的凭证。
 *
 * GET 从查询串或请求头取，POST 从请求体取：插件怎么发都能对上。
 */
function credentials(request: Request, body: Record<string, unknown> = {}) {
  const query = new URL(request.url).searchParams;
  const header = (name: string) => request.headers.get(name) || '';
  return {
    site_uuid: String(query.get('site_uuid') || header('x-sync-site-uuid') || body.site_uuid || ''),
    token: String(query.get('token') || header('x-sync-token') || body.token || ''),
  };
}

function serviceError(error: unknown) {
  if (error instanceof ImportSyncServiceError) return apiFail(error.status, error.code, error.message);
  console.error('TanStack Start sync status error:', error);
  return apiFail(500, 'INTERNAL_ERROR', '服务器内部错误');
}

export const Route = createFileRoute('/api/v1/sync/$platform/job/$id/status')({ server: { handlers: {
  GET: async ({ request, params }) => {
    try {
      return apiOk(await syncJobStatusPayload(params.platform, params.id, credentials(request)));
    } catch (error) {
      return serviceError(error);
    }
  },
  POST: async ({ request, params }) => {
    try {
      const body = await request.json().catch(() => ({})) as Record<string, unknown>;
      return apiOk(await syncJobStatusPayload(params.platform, params.id, credentials(request, body)));
    } catch (error) {
      return serviceError(error);
    }
  },
} } });
