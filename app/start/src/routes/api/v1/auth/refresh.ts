import { createFileRoute } from '@tanstack/react-router';
import { ADMIN_REFRESH_COOKIE, readAdminCookie, withAdminSessionCookies } from '@backend/auth/admin-session-cookie';
import { withPublicAdminCookie } from '@backend/auth/public-admin';
import { refreshAuthTokens } from '@backend/services/auth';
import { apiOk, withAuthService } from '../../../../server/http';

export const Route = createFileRoute('/api/v1/auth/refresh')({
  server: {
    handlers: {
      POST: ({ request }) => withAuthService(async () => {
        const body = await request.json().catch(() => ({}));
        // Admin SPA keeps the refresh token in an HttpOnly cookie; API clients
        // may keep sending it in the JSON body (backwards compatible).
        const refreshToken = String((body as any)?.refresh_token || readAdminCookie(request, ADMIN_REFRESH_COOKIE) || '').trim();
        const result = await refreshAuthTokens({ refresh_token: refreshToken });
        const response = await withPublicAdminCookie(apiOk(result), request, result?.access_token);
        return withAdminSessionCookies(response, request, result);
      }),
    },
  },
});
