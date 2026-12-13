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

/**
 * 扩展包解压后的总体积上限。
 *
 * 上传的 zip 本身限 50 MB，解压后限 200 MB —— 压缩比超过 4 倍就该警惕了。
 *
 * 中央目录里每个条目都记着未压缩大小，所以不解压就能算出「这个包解开会有多大」。
 * 但那只是**第一道防线**：声明值可以伪造（zip 允许随便写一个数），所以真正兜底的是
 * 解压时按实际写出的字节数卡上限（extractExtensionZip）。
 */
export const MAX_EXTENSION_ZIP_MB = 200;
export const MAX_EXTENSION_ZIP_UNCOMPRESSED_BYTES = MAX_EXTENSION_ZIP_MB * 1024 * 1024;

/** 上限的写法：整 MB 就写 MB，否则写字节数。 */
function limitText(bytes: number) {
  return bytes % (1024 * 1024) === 0 ? `${bytes / 1024 / 1024} MB` : `${bytes} 字节`;
}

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

/**
 * 条目名的通用检查：不含空字节、不含反斜杠、不是绝对路径、不是盘符路径。
 */
function checkEntryPath(name: string) {
  if (!name.trim() || name.includes('\0')) throw new Error('ZIP 包含无效文件名');
  if (name.includes('\\')) throw new Error('ZIP 文件名不能包含反斜杠');
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) throw new Error('ZIP 文件名不能使用绝对路径');
}

/** 路径分段不能出现空段、`.` 或 `..`（连续分隔符同样不行）。 */
function checkEntrySegments(path: string) {
  if (path.split('/').some((part) => part === '.' || part === '..' || part === '')) {
    throw new Error('ZIP 文件名包含不安全路径');
  }
}

function entryName(raw: Buffer) {
  const name = raw.toString('utf8');
  checkEntryPath(name);
  checkEntrySegments(name);
  return name;
}

/**
 * 目录条目的名字：中央目录里以 `/` 结尾的就是目录条目。
 *
 * 目录条目只占位、不落盘，但路径安全校验一点不放松 ——
 * 去掉结尾的 `/` 之后照样不能是 `..`、空段、绝对路径或盘符路径。
 */
function directoryEntryName(raw: Buffer) {
  const name = raw.toString('utf8');
  checkEntryPath(name);
  checkEntrySegments(name.endsWith('/') ? name.slice(0, -1) : name);
  return name;
}

const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_CENTRAL_SIGNATURE = 0x02014b50;
const ZIP_LOCAL_SIGNATURE = 0x04034b50;

type ZipCentralEntry = {
  name: string;
  rawName: Buffer;
  /** 目录条目：名字以 `/` 结尾，解压时跳过。 */
  isDirectory: boolean;
  flags: number;
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
};

/**
 * 解析中央目录。
 *
 * 从尾部找 EOCD（中央目录结束记录）定位中央目录，而不是满文件扫特征签名 ——
 * 压缩数据里本来就可能出现同样的四字节，按签名扫会把数据当成条目，
 * 条目名和体积都会算错（体积算错就会误判成炸弹，好包也传不上去）。
 *
 * 条目数按**实际解析出来的条目**算，不是按 zip 自己填的字段 —— 上限必须是
 * 绝对的，不能被包里的数字放松。
 */
function parseZipCentralDirectory(bytes: Uint8Array): ZipCentralEntry[] {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (data.length < 22) throw new Error('ZIP 缺少有效的中心目录');
  let end = data.length - 22;
  const earliest = Math.max(0, end - 65_535);
  while (end >= earliest && (data.readUInt32LE(end) !== ZIP_EOCD_SIGNATURE ||
    end + 22 + data.readUInt16LE(end + 20) !== data.length)) end--;
  if (end < earliest) throw new Error('ZIP 缺少有效的中心目录');

  const declared = data.readUInt16LE(end + 10);
  const centralSize = data.readUInt32LE(end + 12);
  const centralStart = data.readUInt32LE(end + 16);
  // ZIP64 的占位值：条目数超 65535 或偏移超 4 GB。
  // 这里的两个上限（20000 条、200 MB）本来就远低于 ZIP64 的门槛，
  // 带 ZIP64 标记的包一律按超限处理，不去追 ZIP64 扩展记录。
  if (declared === 0xffff || centralSize === 0xffffffff || centralStart === 0xffffffff) {
    throw new Error('ZIP 体积或条目数超出上限');
  }
  if (centralStart + centralSize !== end) throw new Error('ZIP 中心目录无效');

  const entries: ZipCentralEntry[] = [];
  let offset = centralStart;
  while (offset < end) {
    if (offset + 46 > end || data.readUInt32LE(offset) !== ZIP_CENTRAL_SIGNATURE) {
      throw new Error('ZIP 中心目录损坏');
    }
    const nameLength = data.readUInt16LE(offset + 28);
    const extraLength = data.readUInt16LE(offset + 30);
    const commentLength = data.readUInt16LE(offset + 32);
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLength;
    if (nameEnd > end) throw new Error('ZIP 中心目录损坏');
    const rawName = data.subarray(nameStart, nameEnd);
    // 目录条目（名字以 / 结尾）单独识别：它要跳过，但也要计入条目数上限。
    const isDirectory = rawName.length > 0 && rawName[rawName.length - 1] === 0x2f;
    entries.push({
      name: isDirectory ? directoryEntryName(rawName) : entryName(rawName),
      rawName,
      isDirectory,
      flags: data.readUInt16LE(offset + 8),
      method: data.readUInt16LE(offset + 10),
      crc: data.readUInt32LE(offset + 16),
      compressedSize: data.readUInt32LE(offset + 20),
      uncompressedSize: data.readUInt32LE(offset + 24),
      localOffset: data.readUInt32LE(offset + 42),
    });
    if (entries.length > MAX_BACKUP_ZIP_ENTRIES) throw new Error('ZIP 文件条目过多');
    offset = nameEnd + extraLength + commentLength;
  }
  if (offset !== end) throw new Error('ZIP 中心目录长度无效');
  if (entries.length === 0) throw new Error('ZIP 文件缺少中心目录');
  if (declared !== entries.length) throw new Error('ZIP 中心目录条目数不一致');
  return entries;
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

/**
 * 扩展包校验：文件名安全 + 条目数上限 + 解压后体积上限。
 *
 * 解压后体积按中央目录声明的未压缩大小算（不解压就能知道），
 * 超过上限直接拒掉，不给「压缩包很小、解压出来几十 GB」的机会。
 *
 * 目录条目只占位、不落盘，不计入体积；但它们照样计入条目数上限，
 * 也照样要做路径安全校验。
 */
export function validateExtensionZipEntries(bytes: Uint8Array) {
  const entries = parseZipCentralDirectory(bytes);
  let declared = 0;
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    declared += entry.uncompressedSize;
    if (declared > MAX_EXTENSION_ZIP_UNCOMPRESSED_BYTES) {
      throw new Error(`扩展包解压后体积超过 ${MAX_EXTENSION_ZIP_MB} MB 限制`);
    }
  }
  return entries.filter((entry) => !entry.isDirectory).map((entry) => entry.name);
}

export type ExtensionZipEntry = {
  name: string;
  method: number;
  crc: number;
  /** 声明的未压缩大小。 */
  size: number;
  data: Buffer;
};

/**
 * 读出扩展包的条目数据。
 *
 * 落盘用的名字一律取中央目录里的，并且逐项核对 local header ——
 * 解压工具按 local header 落盘，两者不一致时会出现「校验的是一个名字、
 * 写出去的是另一个名字」。
 *
 * 目录条目（名字以 `/` 结尾）不产出条目：解压时文件自己会带出目录，
 * 不需要为目录单独占位。
 */
export function readExtensionZipEntries(bytes: Uint8Array): ExtensionZipEntry[] {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const central = parseZipCentralDirectory(bytes);
  const entries: ExtensionZipEntry[] = [];
  for (const item of central) {
    // 目录条目只占位：路径校验已经做过，这里直接跳过，不落盘。
    if (item.isDirectory) continue;
    if (item.flags & 1) throw new Error('扩展包不能包含加密文件');
    if (item.method !== 0 && item.method !== 8) throw new Error('扩展包只支持未加密的 ZIP 存储或 Deflate 压缩');
    const local = item.localOffset;
    if (local + 30 > data.length || data.readUInt32LE(local) !== ZIP_LOCAL_SIGNATURE) {
      throw new Error('ZIP 文件头损坏');
    }
    const nameLength = data.readUInt16LE(local + 26);
    const extraLength = data.readUInt16LE(local + 28);
    if (data.readUInt16LE(local + 6) !== item.flags || data.readUInt16LE(local + 8) !== item.method ||
      nameLength !== item.rawName.length ||
      !item.rawName.equals(data.subarray(local + 30, local + 30 + nameLength))) {
      throw new Error('ZIP 文件头与中心目录不一致');
    }
    const dataStart = local + 30 + nameLength + extraLength;
    const dataEnd = dataStart + item.compressedSize;
    if (dataEnd > data.length) throw new Error('ZIP 文件数据不完整');
    entries.push({
      name: item.name,
      method: item.method,
      crc: item.crc,
      size: item.uncompressedSize,
      data: data.subarray(dataStart, dataEnd),
    });
  }
  return entries;
}

/**
 * 解压扩展包，上限按**实际写出的字节**判定。
 *
 * 中央目录声明的体积可以伪造，所以它只是第一道防线；真正兜底的是这里：
 * 写出的字节一超过上限就中断管线，磁盘峰值不会超过上限。
 */
export async function extractExtensionZip(
  entries: ExtensionZipEntry[],
  directory: string,
  maxTotalBytes = MAX_EXTENSION_ZIP_UNCOMPRESSED_BYTES,
) {
  const limit = `扩展包解压后体积超过 ${limitText(maxTotalBytes)} 限制`;
  let written = 0;
  for (const entry of entries) {
    // 目录条目不落盘：路径下的目录由文件自己带出来。
    if (entry.name.endsWith('/')) continue;
    const target = join(directory, entry.name);
    const invalid = () => new Error(`ZIP 文件数据损坏：${entry.name}`);
    await mkdir(dirname(target), { recursive: true });
    if (entry.method === 0) {
      if (entry.data.length !== entry.size || crc32(entry.data) !== entry.crc) throw invalid();
      written += entry.data.length;
      if (written > maxTotalBytes) throw new Error(limit);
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
        written += chunk.length;
        if (written > maxTotalBytes) return callback(new Error(limit));
        crc = updateCrc(crc, chunk);
        callback(null, chunk);
      },
      flush(callback) {
        callback((crc ^ 0xffffffff) >>> 0 === entry.crc ? undefined : invalid());
      },
    });
    await pipeline(Readable.from([entry.data]), createInflateRaw(), verify, createWriteStream(target, { flags: 'wx' }));
  }
  return written;
}
