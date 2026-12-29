import { createFileRoute } from '@tanstack/react-router';
import { createMomentComment, listMomentComments, MomentServiceError } from '@backend/services/moments';
import { PublicWriteError } from '@backend/services/public-write';
import { authenticateRequest } from '@backend/auth/session';
import { requestIp } from '@backend/request-ip';
import { apiFail, apiOk } from '../../../../../server/http';
import { readJsonBody } from '../../../../../server/read-body';
import { checkPublicWriteThrottle } from '../../../../../server/public-write-throttle';

/**
 * 说说评论的请求体上限。
 *
 * 字段只有昵称 / 邮箱 / 网址 / 正文，8KB 绰绰有余；超了就是有人在灌数据。
 */
const MAX_BODY_BYTES = 8 * 1024;

export const Route = createFileRoute('/api/v1/moments/$id/comments')({ server: { handlers: {
  GET: async ({ params }) => {
    const id = Number(params.id);
    if (!Number.isInteger(id) || id <= 0) return apiFail(400, 'VALIDATION_ERROR', '无效的说说 ID');
    return apiOk(await listMomentComments(id));
  },
  POST: async ({ params, request }) => {
    const id = Number(params.id);
    try {
      // 完全匿名的写接口：按 IP 限流（10 分钟 10 次）。
      const throttled = checkPublicWriteThrottle('moments:comment', requestIp(request));
      if (throttled) return throttled;
      const body = await readJsonBody(request, MAX_BODY_BYTES);
      // 博主徽标只认服务端验证过的管理员身份：没有令牌就是普通访客。
      const session = await authenticateRequest(request).catch(() => null);
      const isAdmin = session?.role === 'admin';
      // 真实访客 IP 要传进去：说说评论的黑名单按 IP 拦（见 createMomentComment）。
      return apiOk(await createMomentComment(id, body, '', { isAdmin, ip: requestIp(request) }));
    } catch (err) {
      if (err instanceof MomentServiceError) return apiFail(err.status, 'VALIDATION_ERROR', err.message);
      if (err instanceof PublicWriteError) return apiFail(err.status, err.code, err.message);
      throw err;
    }
  },
} } });
