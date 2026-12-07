import { createFileRoute } from '@tanstack/react-router';
import { optionValue } from '@backend/db/options';
import { resolveThemeAssetPath } from '@backend/theme-assets';
import { fileResponse } from '@backend/static/response';

/* 随机封面（没有 cover_url 的文章用它兜底）
 *
 * 原来走外链 img.et：那台服务挂掉时返回的是 HTML 错误页（503「暂时无法
 * 生成图片」），浏览器按 ORB 规则直接拦掉 → 所有没设封面的文章，文章页
 * 大图、上一篇/下一篇缩略图、相关文章缩略图、归档列表缩略图一起裂图。
 *
 * 这里改成用站点自带的图（主题里那几张风景照），永远 200、永远同域，
 * 不再受第三方服务的可用性影响；主题没有场景图时兜底返回一张按 seed
 * 生成的渐变 SVG，保证任何情况下都不会裂图。
 */

/** 场景图池：主题自带的风景照，文件名不带尺寸后缀的那一套（相对轻） */
const SCENES = ['dawn', 'day', 'sunset', 'night', 'rain', 'snow', 'cloud'];

/** 字符串 seed → 稳定的 32 位整数（用于 r= 之外的场景，比如友链 RSS 链接） */
function hashSeed(value: string) {
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  return hash;
}

function gradientSvg(seed: number) {
  const hue = seed % 360;
  const hue2 = (hue + 48) % 360;
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600">',
    '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">',
    `<stop offset="0" stop-color="hsl(${hue},42%,28%)"/>`,
    `<stop offset="1" stop-color="hsl(${hue2},38%,15%)"/>`,
    '</linearGradient></defs>',
    '<rect width="800" height="600" fill="url(#g)"/>',
    '<text x="400" y="320" fill="rgba(255,255,255,.28)" font-size="120" font-family="serif" text-anchor="middle">',
    String(seed % 100),
    '</text></svg>',
  ].join('');
}

export const Route = createFileRoute('/api/v1/media/random-cover')({ server: { handlers: {
  GET: async ({ request }) => {
    const url = new URL(request.url);
    const raw = url.searchParams.get('r') || url.searchParams.get('id') || url.searchParams.get('s') || '';
    const numeric = Number.parseInt(raw, 10);
    const seed = Number.isFinite(numeric) && numeric > 0 ? numeric : hashSeed(raw || 'ficor');
    const scene = SCENES[seed % SCENES.length];

    const activeTheme = await optionValue('active_theme', 'ShanYing').catch(() => 'ShanYing');
    const acceptEncoding = request.headers.get('accept-encoding') || '';
    for (const themeId of [activeTheme, 'ShanYing']) {
      // 优先 -1280 那套（宽度够封面用，体积反而比原图小）
      const path = resolveThemeAssetPath(themeId, `scenes/${scene}-1280.webp`)
        || resolveThemeAssetPath(themeId, `scenes/${scene}.webp`);
      if (!path) continue;
      const response = await fileResponse(path, acceptEncoding);
      if (!response) continue;
      const headers = new Headers(response.headers);
      headers.set('cache-control', 'public, max-age=604800, stale-while-revalidate=2592000');
      return new Response(response.body, { status: response.status, headers });
    }

    return new Response(gradientSvg(seed), {
      status: 200,
      headers: {
        'content-type': 'image/svg+xml; charset=utf-8',
        'cache-control': 'public, max-age=604800, stale-while-revalidate=2592000',
      },
    });
  },
} } });
