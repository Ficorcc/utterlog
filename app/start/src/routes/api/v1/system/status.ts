import { createFileRoute } from '@tanstack/react-router';
import { systemStatusPayload } from '@backend/services/dashboard';
import { apiOk, withAdmin } from '../../../../server/http';

export const Route = createFileRoute('/api/v1/system/status')({ server: { handlers: {
  GET: ({ request }) => withAdmin(request, async () => apiOk(await systemStatusPayload())),
} } });
