import { createFileRoute } from '@tanstack/react-router';
import { createCommentCaptchaChallenge } from '@backend/services/comment-captcha';
import { ephemeral } from '@backend/store/ephemeral';
import { requestIp } from '@backend/request-ip';
import { apiFail, apiOk } from '../../../../server/http';
import { checkPublicWriteThrottle } from '../../../../server/public-write-throttle';

export const Route = createFileRoute('/api/v1/captcha/challenge')({
  server: { handlers: { GET: async ({ request }) => {
    // 完全匿名的接口，先按 IP 限流：验证码本身有算力成本（PoW），
    // 没有频控就能被脚本批量刷，内存表也会被撑大。限流排在最前面。
    const throttled = checkPublicWriteThrottle('captcha:request', requestIp(request));
    if (throttled) return throttled;

    const data = await createCommentCaptchaChallenge();
    // 内存表写不进去时不能假装成功：返回的 challenge 根本没存下来，
    // 用户提交评论时只会收到「验证码错误或已过期」，白跑一趟。
    if (data.mode === 'pow' && !(await ephemeral.get(`captcha:${data.challenge}`))) {
      return apiFail(503, 'CAPTCHA_UNAVAILABLE', '验证码服务繁忙，请稍后再试');
    }
    return apiOk(data);
  } } },
});
