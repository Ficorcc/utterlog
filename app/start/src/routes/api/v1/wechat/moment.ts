import { createFileRoute } from '@tanstack/react-router';
import { optionValue } from '@backend/db/options';
import { publishWechatMoment, WechatServiceError } from '@backend/routes/wechat';
import { secretMatches } from '@backend/system/secret';
import { apiFail, apiOk } from '../../../../server/http';

/**
 * 微信 Bot 说说发布接口（支持带图）。
 *
 * POST /api/v1/wechat/moment
 * Header: x-wechat-token（与 /api/v1/wechat/inbound 共用 wechat_gateway_token）
 * Body: { content?: string, images?: string[], imageUrl?: string, source?: string }
 *
 * images 中的 URL 会被下载进媒体库（moments 目录），站内已有媒体地址直接复用。
 * 密钥未配置时拒绝服务，避免未授权的人往站点发说说。
 */
export function createWechatMomentHandler(
  publisher: (input: Record<string, unknown>) => Promise<unknown>,
  resolveToken: () => Promise<string>,
) {
  return async (request: Request): Promise<Response> => {
    try {
      const secret = (await resolveToken()).trim();
      const provided = String(request.headers.get('x-wechat-token') || '').trim();
      if (!secret) {
        return apiFail(503, 'NOT_CONFIGURED', '微信回调未配置密钥，已拒绝接收');
      }
      if (!secretMatches(secret, provided)) {
        return apiFail(403, 'FORBIDDEN', 'Invalid WeChat gateway token');
      }
      const body = await request.json().catch(() => ({})) as Record<string, unknown>;
      return apiOk(await publisher(body));
    } catch (error) {
      if (error instanceof WechatServiceError) return apiFail(error.status, error.code, error.message);
      console.error('WeChat moment publish error:', error);
      return apiFail(500, 'INTERNAL_ERROR', '发布说说失败');
    }
  };
}

export const Route = createFileRoute('/api/v1/wechat/moment')({ server: { handlers: {
  POST: async ({ request }) => await createWechatMomentHandler(
    publishWechatMoment,
    () => optionValue('wechat_gateway_token', ''),
  )(request),
} } });
