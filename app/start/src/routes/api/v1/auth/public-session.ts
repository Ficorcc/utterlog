import { createFileRoute } from '@tanstack/react-router';
import { publicAdminSession } from '@backend/auth/public-admin';
import { apiOk, withAuthService } from '../../../../server/http';

/** 仅用于前台评论表单：在 `/admin` 登录后判断是否能免验证码投稿。 */
export const Route = createFileRoute('/api/v1/auth/public-session')({
  server: {
    handlers: {
      GET: ({ request }) => withAuthService(async () => apiOk(await publicAdminSession(request))),
    },
  },
});
