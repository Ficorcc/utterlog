import { createFileRoute } from '@tanstack/react-router';
import { authenticateRequest } from '@backend/auth/session';
import { getPostBySlug } from '@backend/public-read';
import { readVisitorFromRequest } from '@backend/services/tracking';
import { apiFail, apiOk } from '../../../../../server/http';

export const Route = createFileRoute('/api/v1/posts/slug/$slug')({ server: { handlers: { GET: async ({ request, params }) => {
  const session = await authenticateRequest(request).catch(() => null);
  const reader = new URL(request.url).searchParams.get('track') === '1' ? readVisitorFromRequest(request) : null;
  // 草稿只有管理员能看 —— 「登录过」不等于「管理员」。
  const post = await getPostBySlug(decodeURIComponent(params.slug), reader, session?.role === 'admin');
  return post ? apiOk(post) : apiFail(404, 'NOT_FOUND', '文章 not found');
} } } });
