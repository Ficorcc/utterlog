import { createFileRoute } from '@tanstack/react-router';
import { acceptFederationFollow, FederationServiceError } from '@backend/routes/compat';
import { PublicWriteError } from '@backend/services/public-write';
import { requestIp } from '@backend/request-ip';
import { FEDERATION_SIGNATURE_HEADER, FEDERATION_TIMESTAMP_HEADER } from '@backend/federation/signature';
import { apiFail, apiOk } from '../../../../server/http';
import { parseJsonBody, readRawText } from '../../../../server/read-body';
import { checkPublicWriteThrottle } from '../../../../server/public-write-throttle';

/** 联邦关注请求的请求体上限。 */
const MAX_BODY_BYTES = 8 * 1024;

export const Route = createFileRoute('/api/v1/federation/follow')({ server: { handlers: {
  POST: async ({ request }) => {
    const throttled = checkPublicWriteThrottle('federation:follow', requestIp(request));
    if (throttled) return throttled;

    try {
      // 签名要把原始请求体算进哈希，所以拿原文而不是解析后的对象。
      const body = await readRawText(request, MAX_BODY_BYTES);
      const result = await acceptFederationFollow(parseJsonBody(body), {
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
