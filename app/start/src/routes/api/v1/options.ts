import { createFileRoute } from '@tanstack/react-router';
import { readPublicResolvedOptionMap, writeOptionMap } from '@backend/services/options';
import { apiOk, withAdmin } from '../../../server/http';

export const Route = createFileRoute('/api/v1/options')({
  server: { handlers: {
    // 公开接口只返回白名单里的键（前台真的读到的那些）。
    // 整张表要走管理员接口 GET /api/v1/admin/options。
    GET: async () => apiOk(await readPublicResolvedOptionMap()),
    PUT: ({ request }) => withAdmin(request, async () => {
      await writeOptionMap(await request.json().catch(() => ({})));
      return apiOk();
    }),
    POST: ({ request }) => withAdmin(request, async () => {
      await writeOptionMap(await request.json().catch(() => ({})));
      return apiOk();
    }),
  } },
});
