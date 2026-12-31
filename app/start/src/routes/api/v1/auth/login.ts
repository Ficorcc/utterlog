import { createFileRoute } from '@tanstack/react-router';
import { withAdminSessionCookies } from '@backend/auth/admin-session-cookie';
import { withPublicAdminCookie } from '@backend/auth/public-admin';
import { loginWithPassword } from '@backend/services/auth';
import { apiOk, withAuthService } from '../../../../server/http';

export const Route = createFileRoute('/api/v1/auth/login')({
  server: {
    handlers: {
      POST: ({ request }) => withAuthService(async () => {
        const body = await request.json().catch(() => ({}));
        const result = await loginWithPassword(body);
        const response = await withPublicAdminCookie(apiOk(result), request, (result as any)?.access_token);
        return withAdminSessionCookies(response, request, result as any);
      }),
    },
  },
});
