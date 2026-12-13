import { createFileRoute } from '@tanstack/react-router';
import { searchPosts } from '@backend/services/search';
import { requestIp } from '@backend/request-ip';
import { apiOk } from '../../../server/http';
import { checkPublicWriteThrottle } from '../../../server/public-write-throttle';

export const Route = createFileRoute('/api/v1/search')({ server: { handlers: {
  GET: async ({ request }) => {
    // 完全匿名的只读接口，但每次都打一次全表 ilike（没有全文索引），还会
    // 顺带打一次付费的 embedding API —— 按 IP 限流，脚本灌不动。
    const throttled = checkPublicWriteThrottle('search:query', requestIp(request));
    if (throttled) return throttled;
    const query = new URL(request.url).searchParams;
    return apiOk(await searchPosts(query.get('q') || '', Number(query.get('limit') || 10)));
  },
} } });
