import { createWriteStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  return c >>> 0;
});

/**
 * 解压的绝对上限。
 *
 * 压缩包自己声明的尺寸不可信 —— 声明 1KB 的条目实际能解出 1TB（zip bomb）。
 * 所以上限一律按**实际写出的字节**判定：流式 Transform 数的是真正落到磁盘的
 * 字节数，超过上限立刻中断管线。
 */
export const MAX_BACKUP_ZIP_ENTRIES = 20_000;
export const MAX_BACKUP_ZIP_ENTRY_BYTES = 512 * 1024 * 1024;
export const MAX_BACKUP_ZIP_TOTAL_BYTES = 4 * 1024 * 1024 * 1024;

function updateCrc(crc: number, bytes: Uint8Array) {
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return crc;
}

/** 分块续算 CRC32（流式写 zip 用）。 */
export function crc32Update(crc: number, bytes: Uint8Array) {
  return updateCrc(crc, bytes);
}

export function crc32(data: Uint8Array) {
  return (updateCrc(0xffffffff, data) ^ 0xffffffff) >>> 0;
}

function entryName(raw: Buffer) {
  const name = raw.toString('utf8');
  if (!name.trim() || name.includes('\0')) throw new Error('ZIP 包含无效文件名');
  if (name.includes('\\')) throw new Error('ZIP 文件名不能包含反斜杠');
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) throw new Error('ZIP 文件名不能使用绝对路径');
  const parts = name.split('/');
  if (parts.some((part) => part === '.' || part === '..' || part === '')) throw new Error('ZIP 文件名包含不安全路径');
  return name;
}

function readZipEntryNames(bytes: Uint8Array) {
  const data = Buffer.from(bytes);
  const names: string[] = [];
  let offset = 0;
  while (offset + 46 <= data.length) {
    const sig = data.readUInt32LE(offset);
    if (sig !== 0x02014b50) {
      offset++;
      continue;
    }
    const nameLen = data.readUInt16LE(offset + 28);
    const extraLen = data.readUInt16LE(offset + 30);
    const commentLen = data.readUInt16LE(offset + 32);
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > data.length) throw new Error('ZIP 中心目录损坏');
    names.push(entryName(data.subarray(nameStart, nameEnd)));
    offset = nameEnd + extraLen + commentLen;
    if (names.length > MAX_BACKUP_ZIP_ENTRIES) throw new Error('ZIP 文件条目过多');
  }
  if (names.length === 0) throw new Error('ZIP 文件缺少中心目录');
  return names;
}

type BackupZipEntry = { name: string; data: Buffer; method: number; size: number; crc: number };

export function readBackupZipEntries(bytes: Uint8Array) {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = data.length - 22;
  const earliestEnd = Math.max(0, end - 65_535);
  while (end >= earliestEnd && (data.readUInt32LE(end) !== 0x06054b50 ||
    end + 22 + data.readUInt16LE(end + 20) !== data.length)) end--;
  if (end < earliestEnd || data.readUInt32LE(end + 4) !== 0) throw new Error('ZIP 缺少有效的中心目录');

  const count = data.readUInt16LE(end + 10);
  const centralStart = data.readUInt32LE(end + 16);
  let offset = centralStart;
  if (!count || count > MAX_BACKUP_ZIP_ENTRIES || count !== data.readUInt16LE(end + 8) ||
    offset + data.readUInt32LE(end + 12) !== end) throw new Error('ZIP 中心目录无效');

  const names = new Set<string>();
  const entries: BackupZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || data.readUInt32LE(offset) !== 0x02014b50) throw new Error('ZIP 中心目录损坏');
    const nameStart = offset + 46;
    const nameLength = data.readUInt16LE(offset + 28);
    const extraLength = data.readUInt16LE(offset + 30);
    const next = nameStart + nameLength + extraLength + data.readUInt16LE(offset + 32);
    if (next > end) throw new Error('ZIP 中心目录损坏');

    const mode = data.readUInt32LE(offset + 38) >>> 28;
    if (mode !== 0 && mode !== 8) throw new Error('备份只能包含普通文件');
    const flags = data.readUInt16LE(offset + 8);
    const method = data.readUInt16LE(offset + 10);
    if ((flags & 1) || (method !== 0 && method !== 8)) throw new Error('备份必须使用未加密的 ZIP 存储或 Deflate 压缩');
    const rawName = data.subarray(nameStart, nameStart + nameLength);
    const local = data.readUInt32LE(offset + 42);
    if (local + 30 + nameLength > centralStart || data.readUInt32LE(local) !== 0x04034b50 ||
      data.readUInt16LE(local + 6) !== flags || data.readUInt16LE(local + 8) !== method ||
      data.readUInt16LE(local + 26) !== nameLength || !rawName.equals(data.subarray(local + 30, local + 30 + nameLength))) {
      throw new Error('ZIP 文件头与中心目录不一致');
    }
    const dataStart = local + 30 + nameLength + data.readUInt16LE(local + 28);
    const dataEnd = dataStart + data.readUInt32LE(offset + 20);
    if (dataEnd > centralStart) throw new Error('ZIP 文件数据不完整');
    const name = entryName(rawName);
    if (!Buffer.from(name).equals(rawName)) throw new Error('备份文件名必须是 UTF-8');
    if (name !== 'database.sql' && !name.startsWith('uploads/') && !name.startsWith('content/')) {
      throw new Error(`备份文件包含不允许的路径：${name}`);
    }
    if (names.has(name)) throw new Error(`备份文件包含重复路径：${name}`);
    names.add(name);
    entries.push({ name, data: data.subarray(dataStart, dataEnd), method, size: data.readUInt32LE(offset + 24), crc: data.readUInt32LE(offset + 16) });
    offset = next;
  }
  if (offset !== end) throw new Error('ZIP 中心目录长度无效');
  return entries;
}

export async function extractBackupZip(entries: BackupZipEntry[], directory: string) {
  if (entries.length > MAX_BACKUP_ZIP_ENTRIES) throw new Error('ZIP 文件条目过多');
  // 已经真正写到磁盘的字节数：解压上限按它判定，不看压缩包自己声明的尺寸。
  let written = 0;
  for (const entry of entries) {
    const target = join(directory, entry.name);
    const invalid = () => new Error(`ZIP 文件数据损坏：${entry.name}`);
    await mkdir(dirname(target), { recursive: true });
    if (entry.method === 0) {
      if (entry.data.length !== entry.size || crc32(entry.data) !== entry.crc) throw invalid();
      written += entry.data.length;
      if (entry.data.length > MAX_BACKUP_ZIP_ENTRY_BYTES) throw new Error(`ZIP 单个文件超出上限：${entry.name}`);
      if (written > MAX_BACKUP_ZIP_TOTAL_BYTES) throw new Error('ZIP 解压总大小超出上限');
      await writeFile(target, entry.data, { flag: 'wx' });
      continue;
    }
    let size = 0;
    let crc = 0xffffffff;
    const verify = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        // 声明值只是参考：超过声明值说明包坏了，超过绝对上限说明这是 bomb。
        if (size > entry.size) return callback(invalid());
        if (size > MAX_BACKUP_ZIP_ENTRY_BYTES) return callback(new Error(`ZIP 单个文件超出上限：${entry.name}`));
        written += chunk.length;
        if (written > MAX_BACKUP_ZIP_TOTAL_BYTES) return callback(new Error('ZIP 解压总大小超出上限'));
        crc = updateCrc(crc, chunk);
        callback(null, chunk);
      },
      flush(callback) {
        callback(size === entry.size && ((crc ^ 0xffffffff) >>> 0) === entry.crc ? undefined : invalid());
      },
    });
    await pipeline(Readable.from([entry.data]), createInflateRaw(), verify, createWriteStream(target, { flags: 'wx' }));
  }
}

export function validateExtensionZipEntries(bytes: Uint8Array) {
  return readZipEntryNames(bytes);
}
