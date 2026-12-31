import { createFileRoute } from '@tanstack/react-router';
import { listComments } from '@backend/public-read';
import { publicAdminUserIdFromRequest } from '@backend/auth/public-admin';
import { authenticateRequest } from '@backend/auth/session';
import { createPublicComment } from '@backend/services/public-comments';
import { commentOwnerCookieName, readAllCommentOwnerHashes } from '@backend/services/public-write';
import { COMMENT_LIKE_COOKIE, readCommentLikeToken } from '@backend/services/comment-likes';
import { requestIp } from '@backend/request-ip';
import { apiOk, apiPaginated, withPublicWrite } from '../../../../server/http';
import { checkPublicWriteThrottle } from '../../../../server/public-write-throttle';

function positive(value: string | null, fallback: number) {
  const number = Number(value || fallback);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : fallback;
}

export const Route = createFileRoute('/api/v1/comments/')({
  server: { handlers: {
    GET: async ({ request }) => {
      const query = new URL(request.url).searchParams;
      const session = await authenticateRequest(request).catch(() => null);
      // 只有管理员能放开 status / user_id / search 这三项，也才能看到
      // 评论者的邮箱与 IP —— 「登录过」不等于「管理员」。
      const isAdmin = session?.role === 'admin';
      // 点赞访客 token：cookie 里没有就现发一个，列表里的「我点过赞」才有依据。
      const visitor = readCommentLikeToken(request);
      const result = await listComments({
        page: positive(query.get('page'), 1), perPage: positive(query.get('per_page'), 20),
        status: isAdmin ? query.get('status') || 'approved' : 'approved',
        postId: positive(query.get('post_id'), 0), topLevel: query.get('top_level') === 'true',
        excludeAdmin: ['1', 'true'].includes(query.get('exclude_admin') || ''), order: query.get('order') || 'desc',
        userId: isAdmin ? positive(query.get('user_id'), 0) : 0,
        search: isAdmin ? query.get('search') || '' : '',
        authed: isAdmin,
        likeVisitor: visitor.value,
        // 私密评论：只有站长和持有签名归属 Cookie 的作者本人看得到正文。
        commentOwnerHashes: readAllCommentOwnerHashes(request),
        viewerIsAdmin: session?.role === 'admin',
      });
      const response = apiPaginated(result.data, result.meta);
      if (visitor.created) {
        const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
        response.headers.set('set-cookie', `${COMMENT_LIKE_COOKIE}=${visitor.value}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secure}`);
      }
      return response;
    },
    POST: ({ request }) => withPublicWrite(async () => {
      // 完全匿名的写接口：按 IP 限流（10 分钟 5 次）。
      // 限流要排在最前面 —— 一条匿名评论要走一次付费 AI 审核加三条通知，
      // 放行之前先确认这个 IP 没有在刷。
      const throttled = checkPublicWriteThrottle('comments:create', requestIp(request));
      if (throttled) return throttled;
      const body = await request.json().catch(() => ({}));
      const session = await authenticateRequest(request).catch(() => null);
      // 后台登录后前台站点拿不到后台令牌；管理员身份改由 HttpOnly 短令牌
      // cookie 传递（WB-109），同样让服务端识别为管理员、免验证码直接上墙。
      const publicAdminUserId = session?.userId ? 0 : await publicAdminUserIdFromRequest(request);
      const result = await createPublicComment(body, {
        ip: requestIp(request),
        userAgent: request.headers.get('user-agent') || '',
        passportToken: request.headers.get('x-utterlog-passport') || '',
        userId: session?.userId || publicAdminUserId || 0,
      });
      const response = apiOk({ id: result.id, status: result.status });
      // 匿名访客的编辑凭证随这条评论一起下发（HttpOnly，浏览器自动带上）：
      // 编辑接口只认服务端签发的凭证，客户端自报的 visitor_id 不再算数。
      if (result.ownerCookie) {
        const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
        response.headers.set('set-cookie', `${commentOwnerCookieName(result.id)}=${result.ownerCookie}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax${secure}`);
      }
      return response;
    }),
  } },
});
