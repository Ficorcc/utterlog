import { createFileRoute } from '@tanstack/react-router';
import { uploadsResponse } from '@backend/static/uploads';

export const Route = createFileRoute('/uploads/$')({
  server: {
    handlers: {
      GET: ({ request, params }) => uploadsResponse(request, `/uploads/${String(params._splat || '')}`)
        || new Response('Not Found', { status: 404 }),
      HEAD: ({ request, params }) => uploadsResponse(request, `/uploads/${String(params._splat || '')}`)
        || new Response('Not Found', { status: 404 }),
    },
  },
});
