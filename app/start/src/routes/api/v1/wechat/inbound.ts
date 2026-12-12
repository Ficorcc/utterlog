import { createFileRoute } from '@tanstack/react-router';
import { optionValue } from '@backend/db/options';
import { processWechatInbound, type WechatInboundMessage, WechatServiceError } from '@backend/routes/wechat';
import { secretMatches } from '@backend/system/secret';
import { apiFail, apiOk } from '../../../../server/http';

/**
 * 微信网关回调入口。
 *
 * 网关收到微信消息后，把规范化后的 JSON POST 到这里；
 * 用 x-wechat-token 头带共享密钥，密钥取自站点的 wechat_gateway_token。
 *
 * 处理函数做成工厂是为了能单测：不 mock 全局模块，直接传假的处理器与密钥来源。
 */
export function createWechatInboundHandler(
  processor: (message: WechatInboundMessage) => Promise<unknown>,
  resolveToken: () => Promise<string>,
) {
  return async (request: Request): Promise<Response> => {
    try {
      const secret = (await resolveToken()).trim();
      const provided = String(request.headers.get('x-wechat-token') || '').trim();
      // 没配密钥 = 拒绝，不是「没配就放行」。
      // 以前是 `if (secret && provided !== secret)` —— 密钥为空时整个判断被短路
      // 跳过，于是任何人 POST 一下就能发文章、把任意网址的图片下载进媒体库、
      // 还能通过网关给站长发消息。
      if (!secret) {
        return apiFail(503, 'NOT_CONFIGURED', '微信回调未配置密钥，已拒绝接收');
      }
      if (!secretMatches(secret, provided)) {
        return apiFail(403, 'FORBIDDEN', 'Invalid WeChat gateway token');
      }
      const body = await request.json().catch(() => ({})) as WechatInboundMessage;
      return apiOk(await processor(body));
    } catch (error) {
      if (error instanceof WechatServiceError) return apiFail(error.status, error.code, error.message);
      console.error('WeChat inbound error:', error);
      return apiFail(500, 'INTERNAL_ERROR', '微信消息处理失败');
    }
  };
}

export const Route = createFileRoute('/api/v1/wechat/inbound')({ server: { handlers: {
  POST: async ({ request }) => await createWechatInboundHandler(
    processWechatInbound,
    () => optionValue('wechat_gateway_token', ''),
  )(request),
} } });
