import { join, normalize } from 'node:path';

const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.br': 'application/octet-stream',
  '.gz': 'application/octet-stream',
  // 音频 / 视频：播放器要靠 Range 拖进度，缺了类型会走下载而不是内嵌播放
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};

export function safeJoin(root: string, pathname: string) {
  const normalized = normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, '');
  return join(root, normalized);
}

function typeFor(path: string) {
  const ext = path.toLowerCase().match(/(\.[a-z0-9]+)(?:\.(?:br|gz))?$/)?.[1] || '';
  return contentTypes[ext] || '';
}

/**
 * 单区间 Range 解析（bytes=start-end / bytes=start- / bytes=-suffix）。
 *
 * 返回 null 表示「不按 Range 处理」（整份返回，这是 RFC 允许的降级）；
 * 返回 'unsatisfiable' 表示区间越界（应回 416）。
 * 多区间（bytes=0-1,5-6）不实现 —— 浏览器播放媒体只用单区间。
 */
export type RangeSpec = { start: number; end: number } | null | 'unsatisfiable';

export function parseSingleRange(header: string, size: number): RangeSpec {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m) return null;
  const startRaw = m[1];
  const endRaw = m[2];
  if (startRaw === '' && endRaw === '') return null;
  let start: number;
  let end: number;
  if (startRaw === '') {
    const suffix = Number(endRaw);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(startRaw);
    end = endRaw === '' ? size - 1 : Number(endRaw);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (start >= size || end < start) return 'unsatisfiable';
  return { start, end: Math.min(end, size - 1) };
}

async function rawFileResponse(path: string, encoding = '', range = '') {
  const file = Bun.file(path);
  if (!(await file.exists())) return null;
  const headers: Record<string, string> = { vary: 'Accept-Encoding' };
  const contentType = typeFor(path);
  if (contentType) headers['content-type'] = contentType;
  if (encoding) {
    headers['content-encoding'] = encoding;
  }

  // 预压缩文件（.br/.gz）不能再切 Range —— 切出来的是压缩流碎片
  if (!encoding && range) {
    const spec = parseSingleRange(range, file.size);
    if (spec === 'unsatisfiable') {
      headers['accept-ranges'] = 'bytes';
      headers['content-range'] = `bytes */${file.size}`;
      return new Response(null, { status: 416, headers });
    }
    if (spec) {
      const slice = file.slice(spec.start, spec.end + 1);
      headers['accept-ranges'] = 'bytes';
      headers['content-range'] = `bytes ${spec.start}-${spec.end}/${file.size}`;
      headers['content-length'] = String(spec.end - spec.start + 1);
      // body 用 stream 而不是 Blob：Bun 的服务端在把 Response 重新包一层时，
      // 文件型 Blob 切片会丢掉结束位置（变成「起点到结尾」），流则原样传递
      return new Response(slice.stream(), { status: 206, headers });
    }
  }

  // content-length 必须显式写：调用方会把 body 重新包一层 Response，
  // 流式 body 本身不带长度，浏览器就拿不到文件总长 → 音频 duration=Infinity、
  // 进度条没法算比例，也就拖不动。
  headers['accept-ranges'] = 'bytes';
  headers['content-length'] = String(file.size);
  return new Response(file.stream(), { headers });
}

export async function fileResponse(path: string, acceptEncoding = '', range = '') {
  const lowerAccept = acceptEncoding.toLowerCase();
  if (!path.endsWith('.br') && !path.endsWith('.gz')) {
    if (lowerAccept.includes('br')) {
      const br = await rawFileResponse(`${path}.br`, 'br');
      if (br) return br;
    }
    if (lowerAccept.includes('gzip')) {
      const gz = await rawFileResponse(`${path}.gz`, 'gzip');
      if (gz) return gz;
    }
  }
  return rawFileResponse(path, path.endsWith('.br') ? 'br' : path.endsWith('.gz') ? 'gzip' : '', range);
}
