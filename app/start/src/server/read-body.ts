import { PublicWriteError } from '@backend/services/public-write';

/**
 * 读请求体并解析成 JSON，超出 limit 字节立刻中断。
 *
 * 为什么不用 request.json()：它会把整个请求体读进内存才轮到业务代码看，
 * 而「限制体积」这件事就变成了「读完再检查」—— 一个超大请求已经把内存吃掉了。
 * 这里边读边计数，超了就把流 cancel 掉。
 *
 * 请求体不是合法 JSON 时返回空对象，让业务校验去报「参数错误」，
 * 与以前 request.json().catch(() => ({})) 的行为一致。
 */
export async function readJsonBody(request: Request, limit: number): Promise<Record<string, unknown>> {
  const raw = await readRawText(request, limit);
  return parseJsonBody(raw);
}

/**
 * 读原始请求体（限长），返回文本。
 *
 * 联邦签名要把**原始请求体**算进哈希，所以需要拿到未经解析的原文。
 */
export async function readRawText(request: Request, limit: number): Promise<string> {
  // 有 content-length 时先看声明值，能在读之前就拒掉
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > limit) throw new PublicWriteError(413, 'PAYLOAD_TOO_LARGE', '请求体太大');

  const body = request.body;
  if (!body) return '';

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw new PublicWriteError(413, 'PAYLOAD_TOO_LARGE', '请求体太大');
    }
    chunks.push(value);
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new TextDecoder().decode(merged);
}

/** 解析 JSON；不是对象（含非法 JSON）时返回空对象。 */
export function parseJsonBody(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}
