import { archiveStatsPayload, getOptionsMap, getOwnerPublic, listMetas } from '@backend/public-read';
import {
  pickThemeMetas,
  pickThemeOptions,
  THEME_CATEGORY_FIELDS,
  THEME_TAG_FIELDS,
} from '@backend/theme-context-fields';
import type { MenuItem, ThemeContextData } from '@/lib/theme-context';
import { DEFAULT_THEME, getThemeManifest, resolveBlogTheme } from '@/lib/theme';
import { resolveSiteTimeZone } from '@/lib/timezone';

function parseMenu(raw: unknown): MenuItem[] {
  if (!raw) return [];
  try {
    const items = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

function expandSocialLinks(opts: Record<string, string>) {
  const nameToKey: Record<string, string> = {
    github: 'social_github',
    x: 'social_twitter',
    twitter: 'social_twitter',
    weibo: 'social_weibo',
    '微博': 'social_weibo',
    telegram: 'social_telegram',
    email: 'social_email',
    '邮箱': 'social_email',
    youtube: 'social_youtube',
    instagram: 'social_instagram',
    '微信': 'social_weixin',
    wechat: 'social_weixin',
    bilibili: 'social_bilibili',
    'b 站': 'social_bilibili',
    '抖音': 'social_douyin',
    tiktok: 'social_tiktok',
    douban: 'social_douban',
    '豆瓣': 'social_douban',
    linkedin: 'social_linkedin',
    mastodon: 'social_mastodon',
    discord: 'social_discord',
    rss: 'social_rss',
  };
  if (!opts.social_links) return;
  try {
    const arr = JSON.parse(opts.social_links);
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (!item?.url && !item?.qr) continue;
      const nameKey = String(item.name || '').toLowerCase().trim();
      const flatKey = nameToKey[nameKey] || `social_${nameKey.replace(/\s+/g, '_')}`;
      if (item.url && !opts[flatKey]) opts[flatKey] = item.url;
    }
  } catch {
  }
}

/**
 * 主题上下文的快照缓存。
 *
 * 同一个页面上主题上下文会被取两遍：__root 的 loader 拿一份（server/document.ts），
 * 页面自己的 loader 再拿一份（server/public-pages.ts），两次之间没有共享 ——
 * 于是每页要打 11 次数据库查询，实际只跑了一半的活。
 *
 * 这里缓存底层取数结果 5 秒：两次调用之间必然命中同一个 in-flight promise，
 * 11 次查询直接砍成 5 次（5 秒后选项改动才会被读到，足够了）。
 *
 * ⚠️ 缓存的是**取数结果**，不是拼好的 ThemeContextData。拼装那一步每次都重做，
 * 因为 expandSocialLinks 是就地改写 options，共享同一个实例会把上一次的
 * 改写结果带进下一次。
 */
type ThemeSnapshot = {
  at: number;
  opts: Record<string, string>;
  categories: any[];
  tags: any[];
  stats: any;
  owner: any;
};

const SNAPSHOT_TTL_MS = 5000;

let snapshot: ThemeSnapshot | null = null;
let snapshotPending: Promise<ThemeSnapshot> | null = null;

async function loadThemeSnapshot(): Promise<ThemeSnapshot> {
  const [opts, categories, tags, stats, ownerData] = await Promise.all([
    getOptionsMap(),
    // 只取白名单里的列：整行 18 列里有一多半前台一处都不读。
    listMetas('category', false, THEME_CATEGORY_FIELDS),
    listMetas('tag', false, THEME_TAG_FIELDS),
    archiveStatsPayload(),
    getOwnerPublic(),
  ]);
  return { at: Date.now(), opts: { ...opts }, categories, tags, stats, owner: ownerData };
}

async function themeSnapshot(): Promise<ThemeSnapshot> {
  const now = Date.now();
  if (snapshot && now - snapshot.at < SNAPSHOT_TTL_MS) return snapshot;
  // 并发调用共用同一个 promise：两个 loader 同时进来时只查一轮
  if (!snapshotPending) {
    snapshotPending = loadThemeSnapshot()
      .then((next) => {
        snapshot = next;
        return next;
      })
      .finally(() => {
        snapshotPending = null;
      });
  }
  return snapshotPending;
}

export async function loadStartThemeContextDirect(): Promise<ThemeContextData> {
  const snap = await themeSnapshot();
  const opts = { ...snap.opts };
  const categories = snap.categories;
  const tags = snap.tags;
  const stats = snap.stats;
  const ownerData = snap.owner;

  const menus: Record<string, MenuItem[]> = {};
  for (const key of Object.keys(opts)) {
    if (key.startsWith('menu_')) menus[key.replace('menu_', '')] = parseMenu(opts[key]);
  }

  expandSocialLinks(opts);
  const socials: Record<string, string> = {};
  for (const key of Object.keys(opts)) {
    if (key.startsWith('social_') && key !== 'social_links' && opts[key]) socials[key.replace('social_', '')] = opts[key];
  }

  const themeOverride = String(process.env.UTTERLOG_THEME_OVERRIDE || '').trim();
  const resolved = resolveBlogTheme(themeOverride || opts.active_theme || DEFAULT_THEME, opts.azure_accent || '');
  const themeName = resolved.theme;
  const owner = ownerData as Record<string, any>;
  const avatarSource = opts.avatar_source || 'auto';
  let ownerAvatar = '';
  switch (avatarSource) {
    case 'profile':
      ownerAvatar = owner.avatar || '';
      break;
    case 'utterlog':
      ownerAvatar = owner.utterlog_avatar || '';
      break;
    case 'gravatar':
      ownerAvatar = owner.gravatar_url || '';
      break;
    default:
      ownerAvatar = owner.avatar || owner.utterlog_avatar || owner.gravatar_url || opts.owner_avatar || '';
  }

  return {
    site: {
      title: opts.site_title || 'Utterlog',
      subtitle: opts.site_subtitle || '',
      description: opts.site_description || '',
      url: opts.site_url || '',
      logo: opts.site_logo || '',
      darkLogo: opts.site_logo_dark || '',
      favicon: opts.site_favicon || '',
    },
    owner: {
      nickname: owner.nickname || opts.owner_nickname || opts.site_title || 'Utterlog',
      bio: owner.bio || opts.owner_bio || opts.site_description || '',
      avatar: ownerAvatar,
      url: owner.url || opts.owner_url || '',
      socials,
    },
    menus,
    categories: pickThemeMetas(categories, THEME_CATEGORY_FIELDS) as unknown as ThemeContextData['categories'],
    tags: pickThemeMetas(tags, THEME_TAG_FIELDS) as unknown as ThemeContextData['tags'],
    locale: opts.site_locale || 'zh-CN',
    timeZone: resolveSiteTimeZone(opts),
    archiveStats: {
      post_count: Number((stats as any).post_count || 0),
      comment_count: Number((stats as any).comment_count || 0),
      word_count: Number((stats as any).word_count || 0),
      days: Number((stats as any).days || 0),
      total_views: Number((stats as any).total_views || 0),
      heatmap: ((stats as any).heatmap || []) as ThemeContextData['archiveStats']['heatmap'],
    },
    theme: {
      name: themeName,
      accent: resolved.accent,
      // 主题清单只有 version 一处被读（styles.css 的缓存版本号），
      // 其余字段不下发。
      manifest: { version: getThemeManifest(themeName).version },
    },
    // 整表 201 键里只有一小部分会被前台读到，其余是后台与机器人专用键。
    options: pickThemeOptions(opts),
  };
}
