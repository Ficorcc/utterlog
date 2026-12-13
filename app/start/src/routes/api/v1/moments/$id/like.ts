import { randomUUID } from 'node:crypto';
import { createFileRoute } from '@tanstack/react-router';
import { MomentServiceError, toggleMomentLike } from '@backend/services/moments';
import { requestIp } from '@backend/request-ip';
import { apiFail, apiOk } from '../../../../../server/http';
import { checkPublicWriteThrottle } from '../../../../../server/public-write-throttle';

const COOKIE_NAME = 'utterlog_moment_like';
const TOKEN_RE = /^[a-f0-9]{32}$/i;

/**
 * 读访客 token。
 *
 * cookie 里已经有 token 就用它：哪怕这条说说上还没有它的点赞记录，也不换人 ——
 * 换了就是「换个人」，脚本每次换一个 token 就能把点赞数刷上去。只有 cookie 里
 * 没有 token 时才现造一个。
 */
function visitorToken(request: Request) {
  const cookie = request.headers.get('cookie') || '';
  const current = cookie.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE_NAME}=`))?.slice(COOKIE_NAME.length + 1) || '';
  if (TOKEN_RE.test(current)) return { value: current, created: false };
  // cookie 里的值不是合法 token：它不可能对应库里的任何一行，换一个并覆盖。
  return { value: randomUUID().replaceAll('-', ''), created: true };
}

export const Route = createFileRoute('/api/v1/moments/$id/like')({
  server: { handlers: {
    POST: async ({ request, params }) => {
      try {
        // 匿名的写接口：按 IP 限流（10 分钟 60 次）。
        const throttled = checkPublicWriteThrottle('moments:like', requestIp(request));
        if (throttled) return throttled;
        const ip = requestIp(request);
        const visitor = visitorToken(request);
        const response = apiOk(await toggleMomentLike(Number(params.id), visitor.value, ip));
        if (visitor.created) {
          const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
          response.headers.set('set-cookie', `${COOKIE_NAME}=${visitor.value}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secure}`);
        }
        return response;
      } catch (err) {
        if (err instanceof MomentServiceError) return apiFail(err.status, err.status === 404 ? 'NOT_FOUND' : 'VALIDATION_ERROR', err.message);
        throw err;
      }
    },
  } },
});
