import { createReadStream, createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32Update } from './zip-safety';

/**
 * 备份包里的一项：包内路径 + 磁盘上的源文件。
 *
 * 这里只记路径，不读内容 —— 备份整个 uploads 目录时，内容有几百 MB，
 * 一次性读进内存再拼 Buffer 会在单线程事件循环上堆出好几份副本。
 */
export type ZipEntrySource = {
  name: string;
  path: string;
};

const CRC_SEED = 0xffffffff;

function dosDateTime(date = new Date()) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = Math.max(1, date.getDate());
  const month = date.getMonth() + 1;
  const year = Math.max(1980, date.getFullYear()) - 1980;
  return { time, date: (year << 9) | (month << 5) | day };
}

/**
 * 读一遍文件算出 CRC32 与长度。
 *
 * ZIP 的本地文件头里写着 CRC 和长度，所以必须先知道它们 —— 代价是每个文件
 * 读两遍（第二遍才是真正写进包里）。内存占用与文件大小无关。
 */
async function crc32File(path: string) {
  let crc = CRC_SEED;
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    const bytes = chunk as Buffer;
    crc = crc32Update(crc, bytes);
    size += bytes.length;
  }
  return { crc: (crc ^ 0xffffffff) >>> 0, size };
}

async function* fileChunks(path: string) {
  for await (const chunk of createReadStream(path)) {
    yield chunk as Buffer;
  }
}

/**
 * 写一个「存储（不压缩）」的 ZIP。
 *
 * 与原来的 buildZip 产物格式完全一致（stored、UTF-8 文件名、DOS 时间戳），
 * 区别是内容从磁盘流式写入，峰值内存与备份体积无关。
 */
export async function writeStoredZip(targetPath: string, entries: ZipEntrySource[]) {
  const stamp = dosDateTime();
  let offset = 0;
  let count = 0;
  const central: Buffer[] = [];

  async function* chunks() {
    for (const entry of entries) {
      const name = Buffer.from(entry.name, 'utf8');
      const { crc, size } = await crc32File(entry.path);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x0800, 6); // Names are UTF-8.
      local.writeUInt16LE(0, 8);
      local.writeUInt16LE(stamp.time, 10);
      local.writeUInt16LE(stamp.date, 12);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(size, 18);
      local.writeUInt32LE(size, 22);
      local.writeUInt16LE(name.length, 26);
      local.writeUInt16LE(0, 28);
      yield local;
      yield name;
      yield* fileChunks(entry.path);

      const centralHeader = Buffer.alloc(46);
      centralHeader.writeUInt32LE(0x02014b50, 0);
      centralHeader.writeUInt16LE(20, 4);
      centralHeader.writeUInt16LE(20, 6);
      centralHeader.writeUInt16LE(0x0800, 8);
      centralHeader.writeUInt16LE(0, 10);
      centralHeader.writeUInt16LE(stamp.time, 12);
      centralHeader.writeUInt16LE(stamp.date, 14);
      centralHeader.writeUInt32LE(crc, 16);
      centralHeader.writeUInt32LE(size, 20);
      centralHeader.writeUInt32LE(size, 24);
      centralHeader.writeUInt16LE(name.length, 28);
      centralHeader.writeUInt16LE(0, 30);
      centralHeader.writeUInt16LE(0, 32);
      centralHeader.writeUInt16LE(0, 34);
      centralHeader.writeUInt16LE(0, 36);
      centralHeader.writeUInt32LE(0, 38);
      centralHeader.writeUInt32LE(offset, 42);
      central.push(centralHeader, name);
      offset += local.length + name.length + size;
      count += 1;
    }
    const centralSize = central.reduce((sum, part) => sum + part.length, 0);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(count, 8);
    end.writeUInt16LE(count, 10);
    end.writeUInt32LE(centralSize, 12);
    end.writeUInt32LE(offset, 16);
    end.writeUInt16LE(0, 20);
    if (central.length) yield Buffer.concat(central);
    yield end;
  }

  await pipeline(Readable.from(chunks()), createWriteStream(targetPath));
  return { entries: count };
}
