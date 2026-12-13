import { createFileRoute } from '@tanstack/react-router';
import { createCommentImageCaptcha } from '@backend/services/comment-captcha';
import { ephemeral } from '@backend/store/ephemeral';
import { requestIp } from '@backend/request-ip';
import { apiFail, apiOk, withPublicWrite } from '../../../../server/http';
import { checkPublicWriteThrottle } from '../../../../server/public-write-throttle';

export const Route = createFileRoute('/api/v1/captcha/image')({
  server: { handlers: { GET: ({ request }) => withPublicWrite(async () => {
    // 完全匿名的接口，先按 IP 限流。限流排在最前面。
    const throttled = checkPublicWriteThrottle('captcha:request', requestIp(request));
    if (throttled) return throttled;

    const data = await createCommentImageCaptcha(requestIp(request));
    // 答案没存进内存表就不能把图片发出去：用户怎么填都过不了校验。
    if (!(await ephemeral.get(`captcha:img:${data.id}`))) {
      return apiFail(503, 'CAPTCHA_UNAVAILABLE', '验证码服务繁忙，请稍后再试');
    }
    return apiOk(data);
  }) } },
});
