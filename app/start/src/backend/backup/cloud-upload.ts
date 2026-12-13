import { createHash, createHmac } from 'node:crypto';
import { createReadStream } from 'node:fs';
import type { StorageSettings } from '../media/storage';

/**
 * 把磁盘上的文件流式 PUT 到 S3 / R2。
 *
 * 备份包动辄几百 MB，走「读成 Buffer 再上传」会在单线程事件循环上再堆一份
 * 完整副本。这里只额外算一遍 payload hash（分块读，内存恒定），请求体交给
 * 运行时从磁盘流式发出。
 *
 * 签名逻辑与媒体上传那套保持一致（同一套凭据、同一套 canonical request），
 * 只是把 body 换成了文件。
 */

function hmac(key: Buffer | string, value: string) {
  return createHmac('sha256', key).update(value).digest();
}

function sha256Hex(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function amzTimestamp(date = new Date()) {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

function s3SigningRegion(driver: string, endpoint: string, region: string) {
  return driver === 's3' && !endpoint.trim() && region === 'auto' ? 'us-east-1' : region;
}

function normalizeObjectKey(objectKey: string) {
  return objectKey.replace(/^\/+/, '').replace(/\/+/g, '/');
}

function s3ObjectUrl(settings: StorageSettings, objectKey: string) {
  const key = normalizeObjectKey(objectKey);
  if (settings.endpoint) {
    const base = new URL(settings.endpoint.replace(/\/+$/, '') + '/');
    base.pathname = `${base.pathname.replace(/\/+$/, '')}/${encodeURIComponent(settings.bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`;
    return base;
  }
  const region = settings.region === 'auto' ? 'us-east-1' : settings.region;
  return new URL(`https://${settings.bucket}.s3.${region}.amazonaws.com/${key.split('/').map(encodeURIComponent).join('/')}`);
}

async function sha256File(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

export async function putStorageFile(settings: StorageSettings, objectKey: string, filePath: string, contentType: string) {
  if (!settings.bucket || !settings.accessKey || !settings.secretKey) throw new Error('S3/R2 配置不完整');
  const url = s3ObjectUrl(settings, objectKey);
  const signingRegion = s3SigningRegion(settings.driver, settings.endpoint, settings.region);
  const { amzDate, dateStamp } = amzTimestamp();
  const payloadHash = await sha256File(filePath);
  const canonicalHeaders = `content-type:${contentType}\nhost:${url.host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'content-type;host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = ['PUT', url.pathname || '/', '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${dateStamp}/${signingRegion}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const kDate = hmac(`AWS4${settings.secretKey}`, dateStamp);
  const kRegion = hmac(kDate, signingRegion);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  const res = await fetch(url, {
    method: 'PUT',
    headers: {
      authorization: `AWS4-HMAC-SHA256 Credential=${settings.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
      'content-type': contentType,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    },
    // Bun.file 是磁盘上的文件：请求体由运行时从磁盘读出，不会整份进内存。
    body: Bun.file(filePath),
    signal: AbortSignal.timeout(30 * 60_000),
  });
  if (!res.ok) {
    const text = (await res.text().catch(() => '')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
    throw new Error(`upload HTTP ${res.status}${text ? `: ${text}` : ''}`);
  }
}
