import { createFileRoute } from '@tanstack/react-router';
import {
  approveMomentComment, deleteMomentComment, MomentServiceError, updateMomentComment,
} from '@backend/services/moments';
import { apiFail, apiOk, withAdmin } from '../../../../server/http';

function commentId(value: string) {
  const id = Number.parseInt(value, 10);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

export const Route = createFileRoute('/api/v1/moment-comments/$id')({ server: { handlers: {
  PUT: ({ request, params }) => withAdmin(request, async () => {
    const id = commentId(params.id);
    if (!id) return apiFail(400, 'BAD_REQUEST', '无效的评论 ID');
    const body = await request.json().catch(() => ({})) as Record<string, unknown>;
    try {
      return apiOk(await updateMomentComment(id, body));
    } catch (err) {
      if (err instanceof MomentServiceError) return apiFail(err.status, 'BAD_REQUEST', err.message);
      throw err;
    }
  }),
  PATCH: ({ request, params }) => withAdmin(request, async () => {
    const id = commentId(params.id);
    if (!id) return apiFail(400, 'BAD_REQUEST', '无效的评论 ID');
    try {
      return apiOk(await approveMomentComment(id));
    } catch (err) {
      if (err instanceof MomentServiceError) return apiFail(err.status, 'NOT_FOUND', err.message);
      throw err;
    }
  }),
  DELETE: ({ request, params }) => withAdmin(request, async () => {
    try {
      return apiOk(await deleteMomentComment(Number(params.id)));
    } catch (err) {
      if (err instanceof MomentServiceError) return apiFail(err.status, 'NOT_FOUND', err.message);
      throw err;
    }
  }),
} } });
