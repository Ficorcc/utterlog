import { createFileRoute } from '@tanstack/react-router';
import { withClearedAdminSessionCookies } from '@backend/auth/admin-session-cookie';
import { withClearedPublicAdminCookie } from '@backend/auth/public-admin';
import { changePassword } from '@backend/services/auth';
import { apiOk, withAuthService } from '../../../../server/http';

export const Route = createFileRoute('/api/v1/auth/password')({
  server: {
    handlers: {
      PUT: ({ request }) => withAuthService(async () => {
        const body = await request.json().catch(() => ({}));
        const result = await changePassword(request, body);
        // 改密码会把 token_version +1，前台 cookie 一并作废。
        return withClearedAdminSessionCookies(withClearedPublicAdminCookie(apiOk(result), request), request);
      }),
    },
  },
});
