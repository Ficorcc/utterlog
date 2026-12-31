import { createFileRoute } from '@tanstack/react-router';
import { withClearedAdminSessionCookies } from '@backend/auth/admin-session-cookie';
import { withClearedPublicAdminCookie } from '@backend/auth/public-admin';
import { logoutSession } from '@backend/services/auth';
import { apiOk, withAuthService } from '../../../../server/http';

export const Route = createFileRoute('/api/v1/auth/logout')({
  server: {
    handlers: {
      POST: ({ request }) => withAuthService(async () => {
        // 真的吊销：令牌版本 +1，这个账号签发过的令牌全部作废。
        await logoutSession(request);
        return withClearedAdminSessionCookies(withClearedPublicAdminCookie(apiOk(null), request), request);
      }),
    },
  },
});
