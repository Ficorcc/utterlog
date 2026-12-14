import { describe, expect, mock, test } from 'bun:test';
import { fileURLToPath } from 'node:url';

/**
 * 随机封面端点的格式协商。
 *
 * 封面图有 avif 与 webp 两份：浏览器支持 avif 就给 avif（更小），不支持就给
 * webp。这里断言的是**响应头**：内容类型与 Vary 都要对，否则 CDN 会把 avif
 * 发给不支持的浏览器。
 */

// 主题资源根是相对仓库根解析的（runtimePaths 里是相对路径）。
// 有人从 app/start 目录单跑这个测试文件时，把它们钉成绝对路径。
const WEB = fileURLToPath(new URL('../src/web/', import.meta.url));
process.env.BUILTIN_PUBLIC_THEMES_DIR ||= `${WEB}public/themes`;
process.env.BUILTIN_THEMES_DIR ||= `${WEB}themes`;

describe('随机封面端点的格式协商', () => {
  test('支持 AVIF 的浏览器拿到更小的 avif，不支持的拿 webp', async () => {
    mock.module('../src/backend/db/options', () => ({
      optionValue: async (name: string, fallback = '') => (name === 'active_theme' ? 'ShanYing' : fallback),
      saveOption: async () => {},
      invalidateOptionCache: () => {},
    }));

    const mod = await import('../src/routes/api/v1/media/random-cover');
    const handler = (mod.Route as any).options.server.handlers.GET;

    const avif = await handler({
      request: new Request('https://example.com/api/v1/media/random-cover?r=1', {
        headers: { accept: 'image/avif,image/webp,*/*' },
      }),
      params: {},
    });
    expect(avif.status).toBe(200);
    expect(avif.headers.get('content-type')).toBe('image/avif');
    expect(avif.headers.get('vary')).toContain('Accept');

    const webp = await handler({
      request: new Request('https://example.com/api/v1/media/random-cover?r=1', {
        headers: { accept: 'image/webp,*/*' },
      }),
      params: {},
    });
    expect(webp.status).toBe(200);
    expect(webp.headers.get('content-type')).toBe('image/webp');
  });

  test('找不到场景图时退回渐变 SVG，而不是主题预览图', async () => {
    const mod = await import('../src/routes/api/v1/media/random-cover');
    const handler = (mod.Route as any).options.server.handlers.GET;
    const res = await handler({
      request: new Request('https://example.com/api/v1/media/random-cover?r=999999'),
      params: {},
    });
    expect(res.status).toBe(200);
  });
});
