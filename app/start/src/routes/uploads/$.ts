import { createFileRoute } from '@tanstack/react-router';
import { uploadsResponse } from '@backend/static/uploads';

async function uploadRoute(request: Request, splat: string) {
  const direct = await uploadsResponse(request, `/uploads/${splat}`);
  return direct || new Response('Not Found', { status: 404 });
}

export const Route = createFileRoute('/uploads/$')({
  server: {
    handlers: {
      GET: ({ request, params }) => uploadRoute(request, String(params._splat || '')),
      HEAD: ({ request, params }) => uploadRoute(request, String(params._splat || '')),
    },
  },
});
