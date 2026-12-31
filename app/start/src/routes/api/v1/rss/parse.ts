import { createFileRoute } from '@tanstack/react-router';
import { ExternalContentServiceError, parseRssUrl } from '@backend/routes/compat';
import { requestIp } from '@backend/request-ip';
import { apiFail, apiOk, withAdmin } from '../../../../server/http';
import { checkPublicWriteThrottle } from '../../../../server/public-write-throttle';

export const Route = createFileRoute('/api/v1/rss/parse')({ server: { handlers: {
  GET: ({ request }) => withAdmin(request, async () => {
    const throttled = checkPublicWriteThrottle('rss:parse', requestIp(request));
    if (throttled) return throttled;
    try {
      return apiOk(await parseRssUrl(new URL(request.url).searchParams.get('url')));
    } catch (error) {
      if (error instanceof ExternalContentServiceError) return apiFail(error.status, error.code, error.message);
      throw error;
    }
  }),
} } });
