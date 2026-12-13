import { createFileRoute } from '@tanstack/react-router';
import { authenticateRequest } from '@backend/auth/session';
import { listMetaRecords, saveMetaRecord } from '@backend/services/metas';
import { apiOk, apiPaginated, withAdmin } from '../../../server/http';

export const Route = createFileRoute('/api/v1/tags')({
  server: { handlers: {
    GET: async ({ request }) => {
      const query = new URL(request.url).searchParams;
      // 同步来源标识只给管理员看：后台的分类标签管理要看得见来源站点。
      const session = await authenticateRequest(request).catch(() => null);
      const isAdmin = session?.role === 'admin';
      const paginated = ['page', 'per_page', 'limit', 'search', 'q'].some((key) => query.has(key));
      const result = await listMetaRecords('tag', {
        includeEmpty: query.get('include_empty') === 'true',
        page: Number(query.get('page') || 1),
        perPage: Number(query.get('per_page') || query.get('limit') || (paginated ? 20 : 500)),
        search: query.get('search') || query.get('q') || '',
        authed: isAdmin,
      });
      return paginated ? apiPaginated(result.rows, result.meta) : apiOk(result.rows);
    },
    POST: ({ request }) => withAdmin(request, async () => {
      const id = await saveMetaRecord('tag', await request.json().catch(() => ({})));
      return apiOk({ id });
    }),
  } },
});
