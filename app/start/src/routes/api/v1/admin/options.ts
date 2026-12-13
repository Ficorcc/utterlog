import { createFileRoute } from '@tanstack/react-router';
import { readResolvedOptionMap } from '@backend/services/options';
import { apiOk, withAdmin } from '../../../../server/http';

/**
 * 管理员读整张 options 表。
 *
 * 公开的 GET /api/v1/options 只返回前台真的读到的那些键（允许名单），
 * 后台的设置页要回填全部设置项，走这个接口。
 */
export const Route = createFileRoute('/api/v1/admin/options')({ server: { handlers: {
  GET: ({ request }) => withAdmin(request, async () => apiOk(await readResolvedOptionMap(true))),
} } });
