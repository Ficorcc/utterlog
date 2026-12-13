import { createFileRoute } from '@tanstack/react-router';
import { applyForLink } from '@backend/services/public-write';
import { requestIp } from '@backend/request-ip';
import { apiOk, withPublicWrite } from '../../../../server/http';
import { readJsonBody } from '../../../../server/read-body';
import { checkPublicWriteThrottle } from '../../../../server/public-write-throttle';

/**
 * 友链申请的请求体上限。
 *
 * 字段只有 name / url / description / logo / avatar / rss_url / email，
 * 8KB 绰绰有余；超了就是有人在灌数据。
 */
const MAX_BODY_BYTES = 8 * 1024;

export const Route = createFileRoute('/api/v1/links/apply')({ server: { handlers: { POST: ({ request }) => {
  // 完全匿名的接口：没有登录、没有验证码。以前连频控都没有，任何人都能往
  // 待审列表里灌。现在按 IP 限流（10 分钟 5 次）。
  const throttled = checkPublicWriteThrottle('links:apply', requestIp(request));
  if (throttled) return throttled;

  return withPublicWrite(async () => {
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    return apiOk(await applyForLink(body));
  });
} } } });
