import { table } from '../config';
import { one } from '../db/helpers';
import { optionValue } from '../db/options';
import { DISPLAY_ID_REMAP_OPTION, parseDisplayIdRemap, type DisplayIdRemap } from '../services/display-id-links';

/**
 * 旧编号的 301 跳转。
 *
 * 2026-12-12 编号按发布顺序重排过（旧的 1..70 → 新的 1..69），外部存下来的旧链接
 * 会静默指到另一篇文章上。options 里的 display_id_remap 记着「旧编号 → 当前编号」，
 * 这里用它把旧链接 301 到现在的文章。
 *
 * 但跳转有个前提：**那个编号现在得是空的**。
 * 旧编号空间和现在的编号空间是重叠的 —— 比如旧 48 是《也说圈子》、旧 49 是
 * 《食粽祈福，挂艾安康》，重排后两个号对调了。于是 /archives/48 现在是《食粽祈福》
 * 的正式地址，/archives/49 才是《也说圈子》的。旧链接想指向《也说圈子》，可这个
 * 地址如今有主了；要是照旧号跳过去，站内的链接（归档页、上下篇、feed、sitemap
 * 都按现在的编号生成）就会全部指错文章。
 *
 * 所以规则是：旧编号 → 当前编号，且这个旧编号现在没有文章在用，才 301。
 * 实践中就是 /archives/70 → /archives/69（70 号在重排后空出来了）。
 */

const CACHE_TTL_MS = 60_000;

let cachedRemap: { value: DisplayIdRemap; at: number } | null = null;

async function remap(): Promise<DisplayIdRemap> {
  const now = Date.now();
  if (cachedRemap && now - cachedRemap.at < CACHE_TTL_MS) return cachedRemap.value;
  const value = parseDisplayIdRemap(await optionValue(DISPLAY_ID_REMAP_OPTION, ''));
  cachedRemap = { value, at: now };
  return value;
}

/** 路径是不是 /archives/<编号>，是的话把编号取出来。 */
export function legacyArchiveNumber(pathname: string) {
  const match = /^\/archives\/(\d+)\/?$/.exec(String(pathname || ''));
  return match ? Number(match[1]) : 0;
}

/** 这个编号现在有没有文章在用。 */
async function numberInUse(displayId: number) {
  const row = await one<{ n: string }>(
    `select 1::text as n from ${table('posts')}
      where type = 'post' and status = 'publish' and display_id = $1 limit 1`,
    [displayId],
  ).catch(() => null);
  return Boolean(row);
}

/**
 * 命中就返回 301 响应，没命中返回 null（继续走正常路由）。
 * 查询串原样带过去。
 */
export async function legacyArchiveRedirect(pathname: string, search = ''): Promise<Response | null> {
  const requested = legacyArchiveNumber(pathname);
  if (!requested) return null;
  const table_ = await remap();
  const target = table_[String(requested)];
  if (!target || target === requested) return null;
  // 这个号现在还有文章在用 —— 跳过去会让站内链接指错文章，不跳。
  if (await numberInUse(requested)) return null;
  const location = `/archives/${target}${search || ''}`;
  return new Response(null, {
    status: 301,
    headers: {
      location,
      // 半小时缓存：编号以后不再变，但万一又重排过，别让 301 卡太久。
      'cache-control': 'public, max-age=1800',
    },
  });
}
