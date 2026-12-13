import { createFileRoute } from '@tanstack/react-router';
import {
  editVisitorComment,
  readCommentOwnerCookie,
} from '@backend/services/public-write';
import { requestIp } from '@backend/request-ip';
import { apiOk, withPublicWrite } from '../../../../../server/http';
import { readJsonBody } from '../../../../../server/read-body';
import { checkPublicWriteThrottle } from '../../../../../server/public-write-throttle';

/**
 * 匿名评论编辑的请求体上限。
 *
 * 编辑只是「刚发出来改个错」，正文 8KB 足够；超了直接拒，不进业务校验。
 */
const MAX_BODY_BYTES = 8 * 1024;

export const Route = createFileRoute('/api/v1/comments/$id/edit')({ server: { handlers: { PUT: ({ request, params }) => withPublicWrite(async () => {
  // 完全匿名的写接口：按 IP 限流（10 分钟 10 次）。
  const throttled = checkPublicWriteThrottle('comments:edit', requestIp(request));
  if (throttled) return throttled;

  const id = Number(params.id);
  const body = await readJsonBody(request, MAX_BODY_BYTES);

  // 归属凭证：服务端签发的 HttpOnly Cookie，发表评论时就下发。
  // query 参数和请求体里的 visitor_id 一律忽略 —— 那是客户端自称的，
  // 谁报对了就能改别人的评论。
  const owner = readCommentOwnerCookie(request, id);
  const result = await editVisitorComment(id, body, {
    cookieOwnerHash: owner?.ownerHash || '',
  });

  return apiOk({ id: result.id });
}) } } });
