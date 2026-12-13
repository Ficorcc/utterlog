import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readBackupZipEntries } from '../src/backend/backup/zip-safety';
import { writeStoredZip } from '../src/backend/backup/zip-writer';

/**
 * 流式写包的行为断言：写出来的包必须能被自家读取器解析回原样。
 *
 * 备份包是「恢复」时唯一的凭据 —— 格式对不上，恢复就等于没有备份。
 */
describe('streaming backup archive', () => {
  test('writes a readable archive whose entries match the source files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'utterlog-zip-'));
    try {
      await mkdir(join(dir, 'uploads'), { recursive: true });
      const dump = join(dir, 'database.sql');
      await writeFile(dump, 'select 1;\n');
      const media = join(dir, 'uploads', 'photo.bin');
      const payload = Buffer.alloc(300 * 1024, 7);
      await writeFile(media, payload);

      const zipPath = join(dir, 'backup.zip');
      await writeStoredZip(zipPath, [
        { name: 'database.sql', path: dump },
        { name: 'uploads/photo.bin', path: media },
      ]);

      const entries = readBackupZipEntries(new Uint8Array(await readFile(zipPath)));
      expect(entries.map((entry) => entry.name)).toEqual(['database.sql', 'uploads/photo.bin']);
      expect(entries[0].data.toString()).toBe('select 1;\n');
      expect(entries[1].data.length).toBe(payload.length);
      expect(Buffer.from(entries[1].data).equals(payload)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('keeps utf-8 entry names readable', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'utterlog-zip-'));
    try {
      const source = join(dir, 'note.txt');
      await writeFile(source, 'ok');
      const zipPath = join(dir, 'backup.zip');
      await writeStoredZip(zipPath, [{ name: 'content/中文/说明.txt', path: source }]);
      const entries = readBackupZipEntries(new Uint8Array(await readFile(zipPath)));
      expect(entries.map((entry) => entry.name)).toEqual(['content/中文/说明.txt']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
