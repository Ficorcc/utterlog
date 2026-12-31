import { createFileRoute } from '@tanstack/react-router';
import { withAdminSessionCookies } from '@backend/auth/admin-session-cookie';
import { withPublicAdminCookie } from '@backend/auth/public-admin';
import { disableTotp, enableTotp, setupTotp, validateTotpLogin } from '@backend/services/auth-security';
import { apiFail, apiOk, withAuthService } from '../../../../../server/http';

export const Route = createFileRoute('/api/v1/auth/totp/$action')({
  server: {
    handlers: {
      POST: ({ request, params }) => withAuthService(async () => {
        const body = await request.json().catch(() => ({}));
        if (params.action === 'setup') return apiOk(await setupTotp(request));
        if (params.action === 'verify') return apiOk(await enableTotp(request, body));
        if (params.action === 'disable') return apiOk(await disableTotp(request, body));
        if (params.action === 'validate') {
          const result = await validateTotpLogin(body);
          const response = await withPublicAdminCookie(apiOk(result), request, result?.access_token);
          return withAdminSessionCookies(response, request, result as any);
        }
        return apiFail(404, 'NOT_FOUND', 'api route not found');
      }),
    },
  },
});
