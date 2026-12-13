import { createHash } from 'node:crypto';
import { avatarPlatformUrls } from '@shared/avatar';

/**
 * 站点自己的头像图床。
 *
 * 站内图片（字体、图标、头像）都走本站这台图床，头像这一段是它的
 * Gravatar 镜像。访客的 IP 落在自己站点上，不会顺手发给第三方。
 */
const SITE_AVATAR_ENDPOINT = 'https://img.ficor.net/avatar';

/**
 * 邮箱 → 本站图床上的头像地址。邮箱为空返回空串。
 */
export function siteAvatarUrl(email: string, size = 256) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return '';
  const hash = createHash('md5').update(normalized).digest('hex');
  return `${SITE_AVATAR_ENDPOINT}/${hash}?s=${size}&d=mp`;
}

/**
 * 允许把访客邮箱哈希发过去的外部头像平台。
 *
 * 候选链是「按序试」的：第一家不返回 404，链条就停在它上面，每多一家
 * 就等于每浏览一条评论多把访客的 IP 送出去一次。所以这里只留两家，
 * gravatar.com / libravatar / loli.net 全部出局（要么不可达，要么把
 * 哈希交给第三方）。
 */
const ALLOWED_PLATFORM_HOSTS = new Set(['cravatar.cn', 'weavatar.com']);

/**
 * 评论者头像候选链。
 *
 * 顺序固定，前端按序尝试，加载失败（404 / 加载错误）就换下一家，
 * 全部失败再退回「昵称首字」占位：
 *
 *   1. Utterlog 自带 —— 邮箱能匹配到本站注册用户时，他在本站上传的头像（users.avatar）
 *   2. 站点自己的图床 —— 本站这台图床上的头像镜像
 *   3. Cravatar
 *   4. Weavatar
 *
 * 两个坑：
 *
 * - 「Utterlog 自带」必须只在真的匹配到本站用户且他上传过头像时才有值。
 *   本站 ID 服务（id.utterlog.com）对任何邮箱都会 302 到 Gravatar 默认图，
 *   永远返回图片 —— 放第一项会让后面几家永远轮不到。
 *
 * - 每一家外部平台都必须带「没有头像就 404」的参数（d=404 / default=404）。
 *   默认行为是给一张通用占位图（mystery person），链条会在第一家就停下，
 *   「昵称首字」占位也就永远轮不到。本站图床忽略 d=404，它自己的兜底图
 *   直接返回 200 —— 把它排在外部平台前面，访客的 IP 就不用出站了。
 */
export function avatarCandidates(email: string, siteAvatar = '', size = 80): string[] {
  const list: string[] = [];
  const site = String(siteAvatar || '').trim();
  if (site) list.push(site);
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return list;
  const own = siteAvatarUrl(normalized, size);
  if (own) list.push(own);
  const md5 = createHash('md5').update(normalized).digest('hex');
  const sha256 = createHash('sha256').update(normalized).digest('hex');
  list.push(...avatarPlatformUrls(md5, sha256, size).filter((url) => {
    try {
      return ALLOWED_PLATFORM_HOSTS.has(new URL(url).host);
    } catch {
      return false;
    }
  }));
  return list;
}
