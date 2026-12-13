import { createFileRoute } from '@tanstack/react-router';
import { authenticateRequest } from '@backend/auth/session';
import { asContentResource, ContentRecordError, createContentRecord, listContentRecords } from '@backend/services/content-records';
import { apiFail, apiOk, apiPaginated, withAdmin } from '../../../server/http';

export const Route = createFileRoute('/api/v1/$resource')({
  server: { handlers: {
    GET: async ({ request, params }) => {
      try {
        const resource = asContentResource(params.resource);
        const query = new URL(request.url).searchParams;
        const session = await authenticateRequest(request).catch(() => null);
        // 草稿状态与友链邮箱只有管理员能看 —— 「登录过」不等于「管理员」。
        const result = await listContentRecords(resource, {
          page: Number(query.get('page') || 1),
          perPage: Number(query.get('per_page') || query.get('limit') || 20),
          status: query.get('status') || '',
          authed: session?.role === 'admin',
        });
        return apiPaginated(result.rows, result.meta);
      } catch (error) {
        if (error instanceof ContentRecordError) return apiFail(error.status, error.code, error.message);
        throw error;
      }
    },
    POST: async ({ request, params }) => {
      let resource;
      try {
        resource = asContentResource(params.resource);
      } catch (error) {
        if (error instanceof ContentRecordError) return apiFail(error.status, error.code, error.message);
        throw error;
      }
      return withAdmin(request, async (session) => {
        try {
          const body = await request.json().catch(() => ({})) as Record<string, unknown>;
          return apiOk(await createContentRecord(resource, body, session.userId));
        } catch (error) {
          if (error instanceof ContentRecordError) return apiFail(error.status, error.code, error.message);
          throw error;
        }
      });
    },
  } },
});
