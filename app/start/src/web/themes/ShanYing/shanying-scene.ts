'use client';

/**
 * ShanYing · 山景图层
 *
 * 原主题把一个「跟随访客时间变化的富士山场景」做成了首页 Hero 与页脚的背景：
 * 清晨 / 白天 / 黄昏 / 夜晚四套基础图，另有云、雨、雪三种天气叠加层。
 * 这 7 张图已随主题包一起发布到 `/themes/ShanYing/scenes/`，因此既能被
 * 内置主题直接引用，也能被上传的主题 zip 原样带走。
 *
 * 天气无法可靠获取（Utterlog 的 visitorWeather 只有温度/湿度/天气码），
 * 所以默认只按时间挑场景；`options.shanying_scene` 可强制指定某一个。
 */

export const SHANYING_SCENES = ['dawn', 'day', 'sunset', 'night', 'cloud', 'rain', 'snow'] as const;

export type ShanYingScene = (typeof SHANYING_SCENES)[number];

export function sceneImageUrl(scene: ShanYingScene | string) {
  const safe = (SHANYING_SCENES as readonly string[]).includes(scene) ? scene : 'day';
  return `/themes/ShanYing/scenes/${safe}.webp`;
}

/**
 * 1280px 宽的版本，供 `srcset` 使用。
 *
 * 原图是 1774×887、单张约 339KB。Hero 是首页的 LCP 元素，而手机/平板/小笔记本
 * 的视口远小于 1774px，下载全尺寸纯属浪费。`sizes="100vw"` 让浏览器按视口宽度
 * 与 DPR 自己挑：窄屏取这张（约 160KB），宽屏仍回落到原图，桌面观感不变。
 */
export function sceneImageSmallUrl(scene: ShanYingScene | string) {
  const safe = (SHANYING_SCENES as readonly string[]).includes(scene) ? scene : 'day';
  return `/themes/ShanYing/scenes/${safe}-1280.webp`;
}

/**
 * AVIF 版本（给 `<picture>` 的 `<source type="image/avif">` 用）。
 *
 * 同一张图另存了一份 AVIF：同尺寸下比 WebP 小 31%~52%（见 scenes/ 目录），
 * 支持 AVIF 的浏览器（Chrome 85+ / Firefox 93+ / Safari 16.4+）会自动
 * 取更小的那份，其余浏览器落到 `<picture>` 里的 WebP 兜底。
 *
 * 尺寸必须与 WebP 完全一致（1774×887 / 1280×640），否则 `srcset` 里的
 * `1774w` / `1280w` 宽度描述会和实际文件对不上，浏览器会挑错图。
 */
export function sceneImageAvifUrl(scene: ShanYingScene | string) {
  const safe = (SHANYING_SCENES as readonly string[]).includes(scene) ? scene : 'day';
  return `/themes/ShanYing/scenes/${safe}.avif`;
}

/** 1280px 宽的 AVIF 版本，供 `srcset` 使用（与 sceneImageSmallUrl 对应）。 */
export function sceneImageAvifSmallUrl(scene: ShanYingScene | string) {
  const safe = (SHANYING_SCENES as readonly string[]).includes(scene) ? scene : 'day';
  return `/themes/ShanYing/scenes/${safe}-1280.avif`;
}

/**
 * 720px 宽的移动端版本（AVIF / WebP）。
 * PageSpeed 移动端（412px × DPR 1.75 ≈ 721px）此前只能选 1280w 档，
 * LCP 图 day-1280.avif 达 90,890 字节；720w 档只有 34,575 字节（-62%），
 * 且高 DPI 手机仍然清晰。桌面端继续由 1280w / 1774w 承担，观感不变。
 */
export function sceneImageAvifMobileUrl(scene: ShanYingScene | string) {
  const safe = (SHANYING_SCENES as readonly string[]).includes(scene) ? scene : 'day';
  return `/themes/ShanYing/scenes/${safe}-720.avif`;
}

export function sceneImageMobileUrl(scene: ShanYingScene | string) {
  const safe = (SHANYING_SCENES as readonly string[]).includes(scene) ? scene : 'day';
  return `/themes/ShanYing/scenes/${safe}-720.webp`;
}

/** 按访客本地时间选场景，和原主题 `hour<6 || hour>=18` 的判定保持一致。 */
export function sceneByHour(hour: number): ShanYingScene {
  if (hour < 5) return 'night';
  if (hour < 8) return 'dawn';
  if (hour < 16) return 'day';
  if (hour < 19) return 'sunset';
  return 'night';
}

export function resolveScene(forced?: string, hour = new Date().getHours()): ShanYingScene {
  if (forced && (SHANYING_SCENES as readonly string[]).includes(forced)) return forced as ShanYingScene;
  return sceneByHour(hour);
}

/* ── 四季图 ───────────────────────────────────────────────────────
 * 原主题页脚按当前月份换四季底图，Hero 的「照片堆」用的也是这四张。
 * 3-5 春 / 6-8 夏 / 9-11 秋 / 其余 冬，和原主题 `$season` 完全一致。
 */

export const SHANYING_SEASONS = ['spring', 'summer', 'autumn', 'winter'] as const;

export type ShanYingSeason = (typeof SHANYING_SEASONS)[number];

export function seasonImageUrl(season: ShanYingSeason | string) {
  const safe = (SHANYING_SEASONS as readonly string[]).includes(season) ? season : 'spring';
  return `/themes/ShanYing/seasons/${safe}.webp`;
}

/**
 * AVIF 版本（给 `<picture>` 的 `<source type="image/avif">` 用）。
 *
 * 同一张图另存了一份 AVIF：同尺寸下比 WebP 小 37%~42%（见 seasons/ 目录），
 * 支持 AVIF 的浏览器会自动取更小的那份，其余浏览器落到 `<picture>` 里的
 * WebP 兜底。
 */
export function seasonImageAvifUrl(season: ShanYingSeason | string) {
  const safe = (SHANYING_SEASONS as readonly string[]).includes(season) ? season : 'spring';
  return `/themes/ShanYing/seasons/${safe}.avif`;
}

export function seasonByMonth(month: number): ShanYingSeason {
  if (month >= 3 && month <= 5) return 'spring';
  if (month >= 6 && month <= 8) return 'summer';
  if (month >= 9 && month <= 11) return 'autumn';
  return 'winter';
}

export function currentSeason(month = new Date().getMonth() + 1): ShanYingSeason {
  return seasonByMonth(month);
}
