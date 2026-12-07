import { table } from '../config';
import { exec, nowUnix, one } from '../db/helpers';

const musicPlatforms = new Set(['netease', 'tencent', 'kugou', 'kuwo', 'local']);
const musicAssets = new Set(['cover', 'stream', 'lyric']);

export class MusicProxyError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

function musicPlatform(value: string) {
  const platform = value.trim().toLowerCase();
  if (platform === 'qq') return 'tencent';
  return musicPlatforms.has(platform) ? platform : '';
}

function musicId(value: string) {
  const id = value.trim();
  return /^[a-zA-Z0-9_-]{1,100}$/.test(id) ? id : '';
}

async function metingFetch(platform: string, path: string, init: RequestInit = {}) {
  return fetch(`https://meting.yite.net/api/v1/${platform}${path}`, {
    ...init,
    signal: AbortSignal.timeout(15000),
    headers: { 'User-Agent': 'Utterlog-Bun/1.0', ...(init.headers || {}) },
  });
}

/* ── 本地曲库（platform = local） ──────────────────────────────────
 *
 * 本站自己上传的 mp3 记的是 platform='local'，它们不在 meting 的曲库里。
 * 代理原来把 'local' 当成不支持的平台直接 400 —— 站内所有本地歌的封面请求
 * 全废，前台只能落回黑胶。这里改成回源本站的 ul_music：封面/播放地址都是
 * 站内地址，302 过去即可；没有封面时按「歌名 歌手」到网易云公开搜索接口
 * 找一张原曲封面并写回库里（只认歌名与歌手都对得上的，宁可不给）。
 */

/** 302 跳到站内相对地址（/uploads/...）或外部地址都能用 */
function redirectTo(location: string) {
  return new Response(null, {
    status: 302,
    headers: { location, 'cache-control': 'public, max-age=600' },
  });
}

async function localSongRow(id: string) {
  const numeric = Number(id);
  if (!Number.isInteger(numeric) || numeric <= 0) return null;
  return one<{ id: number; title: string; artist: string; cover_url: string; play_url: string }>(
    `select id, coalesce(title,'') as title, coalesce(artist,'') as artist,
            coalesce(cover_url,'') as cover_url, coalesce(play_url,'') as play_url
     from ${table('music')} where id = $1`,
    [numeric],
  ).catch(() => null);
}

/** 去掉括号后缀：稻香(治愈版) → 稻香 */
function stripParen(value: string) {
  return String(value || '').replace(/[（(【[].*?[）)】\]]/g, '').trim();
}

/**
 * 按「歌名 歌手」到网易云公开搜索接口找原曲封面。
 * 只认歌名完全一致、且歌手也一致的那一条 —— 宁可不给（前台落回黑胶），
 * 也不要给一张别的专辑的封面。
 */
async function resolveNeteaseCover(title: string, artist: string) {
  const queryTitle = stripParen(title);
  const queryArtist = stripParen(artist);
  if (!queryTitle) return '';
  const upstream = await fetch('https://music.163.com/api/cloudsearch/pc', {
    method: 'POST',
    signal: AbortSignal.timeout(12000),
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'Mozilla/5.0' },
    body: new URLSearchParams({ s: [queryTitle, queryArtist].filter(Boolean).join(' '), type: '1', limit: '10', offset: '0' }),
  }).catch(() => null);
  if (!upstream?.ok) return '';
  const data = await upstream.json().catch(() => ({}));
  const songs: any[] = Array.isArray((data as any)?.result?.songs) ? (data as any).result.songs : [];
  for (const song of songs) {
    if (stripParen(song?.name || '') !== queryTitle) continue;
    const names = (Array.isArray(song?.ar) ? song.ar : [])
      .map((item: any) => stripParen(item?.name || ''))
      .filter(Boolean);
    if (queryArtist && !names.includes(queryArtist)) continue;
    const picUrl = String(song?.al?.picUrl || '');
    if (picUrl) return picUrl;
  }
  return '';
}

async function proxyLocalAsset(id: string, asset: string) {
  const song = await localSongRow(id);
  if (!song) throw new MusicProxyError(404, 'MUSIC_NOT_FOUND', '本地歌曲不存在');
  if (asset === 'lyric') {
    // 本站曲库没存歌词：返回空歌词（前台显示「暂无歌词」），别再报错
    return new Response('', { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }
  if (asset === 'stream') {
    const playUrl = song.play_url.trim();
    if (!playUrl) throw new MusicProxyError(404, 'MUSIC_STREAM_NOT_FOUND', '本地歌曲没有播放地址');
    return redirectTo(playUrl);
  }
  let cover = song.cover_url.trim();
  if (!cover) {
    cover = await resolveNeteaseCover(song.title, song.artist);
    if (cover) {
      await exec(
        `update ${table('music')} set cover_url = $1, updated_at = $2 where id = $3`,
        [cover, nowUnix(), song.id],
      ).catch(() => {});
    }
  }
  if (!cover) throw new MusicProxyError(404, 'MUSIC_COVER_NOT_FOUND', '本地歌曲没有封面');
  return redirectTo(cover);
}

export async function searchMusic(input: { platform?: string; server?: string; q?: string; page?: number; limit?: number }) {
  const platform = musicPlatform(input.platform || input.server || 'netease');
  const query = String(input.q || '').trim();
  const page = Math.max(1, Number(input.page || 1) || 1);
  const limit = Math.min(50, Math.max(1, Number(input.limit || 20) || 20));
  if (!platform) throw new MusicProxyError(400, 'VALIDATION_ERROR', '不支持的音乐平台');
  if (!query) throw new MusicProxyError(400, 'VALIDATION_ERROR', 'q parameter required');
  const upstream = await metingFetch(platform, `/search?q=${encodeURIComponent(query)}&page=${page}&limit=${limit}`).catch(() => null);
  if (!upstream?.ok) throw new MusicProxyError(400, 'MUSIC_SEARCH_FAILED', '音乐搜索失败');
  return upstream.json().catch(() => ({}));
}

export async function proxyMusicAsset(input: { platform: string; id: string; asset: string; range?: string }) {
  const platform = musicPlatform(input.platform);
  const id = musicId(input.id);
  const asset = input.asset;
  if (!platform || !id || !musicAssets.has(asset)) {
    throw new MusicProxyError(400, 'VALIDATION_ERROR', 'invalid music proxy request');
  }
  if (platform === 'local') return proxyLocalAsset(id, asset);
  const headers: Record<string, string> = {};
  if (input.range) headers.Range = input.range;
  const upstream = await metingFetch(platform, `/songs/${encodeURIComponent(id)}/${asset}`, { headers }).catch(() => null);
  if (!upstream?.ok && upstream?.status !== 206) {
    throw new MusicProxyError(upstream?.status || 502, 'MUSIC_PROXY_FAILED', 'music proxy request failed');
  }
  const responseHeaders = new Headers();
  for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control', 'etag', 'last-modified']) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }
  if (!responseHeaders.has('cache-control')) responseHeaders.set('cache-control', asset === 'stream' ? 'private, max-age=3600' : 'public, max-age=86400');
  if (asset === 'lyric' && !responseHeaders.has('content-type')) responseHeaders.set('content-type', 'text/plain; charset=utf-8');
  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
}
