import { createFileRoute } from '@tanstack/react-router';
import { withPublicAdminCookie } from '@backend/auth/public-admin';
import { refreshAuthTokens } from '@backend/services/auth';
import { apiOk, withAuthService } from '../../../../server/http';

export const Route = createFileRoute('/api/v1/auth/refresh')({
  server: {
    handlers: {
      POST: ({ request }) => withAuthService(async () => {
        const body = await request.json().catch(() => ({}));
        const result = await refreshAuthTokens(body);
        return withPublicAdminCookie(apiOk(result), request, result?.access_token);
      }),
    },
  },
});
