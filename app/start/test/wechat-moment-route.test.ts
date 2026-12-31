/**
 * 微信说说发布接口的 HTTP 契约测试。
 *
 * 校验共享密钥鉴权、报文解析，以及内容/图片同时为空时的 400 响应。
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { WechatServiceError } from '../src/backend/routes/wechat';
import { createWechatMomentHandler } from '../src/routes/api/v1/wechat/moment';

const captured: Record<string, unknown>[] = [];

const handler = createWechatMomentHandler(
  async (input) => {
    if (!String(input.content || '').trim() && !(Array.isArray(input.images) && input.images.length)) {
      throw new WechatServiceError(400, 'VALIDATION_ERROR', '说说内容或图片不能为空');
    }
    captured.push(input);
    return { ok: true, published: true, content: input.content || '', images: input.images || [] };
  },
  async () => 'secret-123',
);

const server = Bun.serve({ port: 0, fetch: async (request) => await handler(request) });
const base = `http://127.0.0.1:${server.port}/api/v1/wechat/moment`;

afterAll(() => { server.stop(true); });

describe('POST /api/v1/wechat/moment', () => {
  test('带图说说报文能被原样解析', async () => {
    captured.length = 0;
    const payload = {
      content: '今天拍到的云',
      images: ['https://media.example.com/moments/a.jpg', 'https://media.example.com/moments/b.jpg'],
      source: 'wechat',
    };
    const res = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-wechat-token': 'secret-123' },
      body: JSON.stringify(payload),
    });
    expect(res.status).toBe(200);
    expect(captured[0]).toEqual(payload);
  });

  test('错误密钥被拒绝', async () => {
    captured.length = 0;
    const res = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-wechat-token': 'wrong' },
      body: JSON.stringify({ content: 'hi' }),
    });
    expect(res.status).toBe(403);
    expect(captured.length).toBe(0);
  });

  test('未配置密钥时拒绝服务', async () => {
    const noSecret = createWechatMomentHandler(async () => ({ ok: true }), async () => '');
    const res = await noSecret(new Request(base, { method: 'POST', body: '{}' }));
    expect(res.status).toBe(503);
  });

  test('内容与图片都为空时返回 400', async () => {
    const res = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-wechat-token': 'secret-123' },
      body: JSON.stringify({ content: '', images: [] }),
    });
    expect(res.status).toBe(400);
  });
});
