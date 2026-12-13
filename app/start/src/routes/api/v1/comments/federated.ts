import { createFileRoute } from '@tanstack/react-router';
import { createFederatedComment, FederationServiceError } from '@backend/routes/compat';
import { PublicWriteError } from '@backend/services/public-write';
import { requestIp } from '@backend/request-ip';
import { FEDERATION_SIGNATURE_HEADER, FEDERATION_TIMESTAMP_HEADER } from '@backend/federation/signature';
import { apiFail, apiOk } from '../../../../server/http';
import { parseJsonBody, readRawText } from '../../../../server/read-body';
import { checkPublicWriteThrottle } from '../../../../server/public-write-throttle';

/** 联邦评论的请求体上限：正文最多 5000 字，留些余量给作者字段。 */
const MAX_BODY_BYTES = 16 * 1024;

export const Route = createFileRoute('/api/v1/comments/federated')({ server: { handlers: {
  POST: async ({ request }) => {
    // 匿名接口：签名才是真正的闸门，但限流还是要有的 —— 拿不到签名的人
    // 也能无限次打这个端点。
    const throttled = checkPublicWriteThrottle('federation:comment', requestIp(request));
    if (throttled) return throttled;

    try {
      // 签名要把原始请求体算进哈希，所以拿原文而不是解析后的对象。
      const body = await readRawText(request, MAX_BODY_BYTES);
      const result = await createFederatedComment(parseJsonBody(body), {
        method: request.method,
        path: new URL(request.url).pathname,
        timestamp: request.headers.get(FEDERATION_TIMESTAMP_HEADER) || '',
        signature: request.headers.get(FEDERATION_SIGNATURE_HEADER) || '',
        body,
      });
      return apiOk(result);
    } catch (error) {
      if (error instanceof FederationServiceError) return apiFail(error.status, error.code, error.message);
      if (error instanceof PublicWriteError) return apiFail(error.status, error.code, error.message);
      throw error;
    }
  },
} } });
