import { createFileRoute } from '@tanstack/react-router';
import { MomentServiceError, replyToMomentComment } from '@backend/services/moments';
import { apiFail, apiOk, withAdmin } from '../../../../../server/http';

export const Route = createFileRoute('/api/v1/moment-comments/$id/reply')({ server: { handlers: {
  POST: ({ request, params }) => withAdmin(request, async (session) => {
    const id = Number.parseInt(params.id, 10);
    if (!Number.isInteger(id) || id <= 0) return apiFail(400, 'BAD_REQUEST', '无效的评论 ID');
    const body = await request.json().catch(() => ({}));
    try {
      return apiOk(await replyToMomentComment(id, session.userId, body));
    } catch (err) {
      if (err instanceof MomentServiceError) return apiFail(err.status, 'BAD_REQUEST', err.message);
      return apiFail(400, 'BAD_REQUEST', err instanceof Error ? err.message : '回复失败');
    }
  }),
} } });
