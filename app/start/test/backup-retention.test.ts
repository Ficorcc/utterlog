import { describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * 保留策略的行为断言。
 *
 * 以前只清 .zip：数据库导出残留的 .sql、手工留的 .tar.gz 永远不会被清理。
 * 这次按「是不是备份产物」来认，同时不能误伤备份目录里的其它文件。
 */
const { cleanupOldBackups } = await import('../src/backend/routes/backup');

async function withBackupDir<T>(run: (dir: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), 'utterlog-backup-case-'));
  const previous = process.env.BACKUP_DIR;
  process.env.BACKUP_DIR = dir;
  try {
    return await run(dir);
  } finally {
    if (previous === undefined) delete process.env.BACKUP_DIR;
    else process.env.BACKUP_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * 显式写好修改时间。
 *
 * 保留策略按 mtime 排序决定谁是「最新」。要是全靠写文件时自然产生的时间戳，
 * 同一时刻写下的几个文件在时间粒度粗的文件系统上会拿到**同一个** mtime
 * （Linux runner 上就是这样），排序结果就变成由目录读取顺序决定 —— 同一份
 * 代码在 macOS 上过、在 CI 上挂，而且挂成什么样还不一定。
 */
async function writeBackupFile(path: string, content: string, mtime: string) {
  await writeFile(path, content);
  await utimes(path, new Date(mtime), new Date(mtime));
}

describe('backup retention', () => {
  test('removes old backups of any format and keeps unrelated files', async () => {
    await withBackupDir(async (dir) => {
      await writeBackupFile(join(dir, 'utterlog-backup-20260101-000000.zip'), 'a', '2026-01-01T00:00:00Z');
      await writeBackupFile(join(dir, 'db-20260101.sql'), 'b', '2026-01-02T00:00:00Z');
      await writeBackupFile(join(dir, 'utterlog-backup-20260102.tar.gz'), 'c', '2026-01-03T00:00:00Z');
      await writeBackupFile(join(dir, 'notes.txt'), 'keep', '2026-01-04T00:00:00Z');

      const deleted = cleanupOldBackups(1);

      const left = (await readdir(dir)).sort();
      expect(deleted).toBe(2);
      expect(left).toContain('notes.txt');
      expect(left).not.toContain('utterlog-backup-20260101-000000.zip');
      expect(left).not.toContain('db-20260101.sql');
    });
  });

  test('keeps every backup when the limit is not reached', async () => {
    await withBackupDir(async (dir) => {
      await writeBackupFile(join(dir, 'utterlog-backup-20260101-000000.zip'), 'a', '2026-01-01T00:00:00Z');
      await writeBackupFile(join(dir, 'utterlog-backup-20260102-000000.zip'), 'b', '2026-01-02T00:00:00Z');
      const deleted = cleanupOldBackups(10);
      expect(deleted).toBe(0);
      expect((await readdir(dir)).sort()).toEqual([
        'utterlog-backup-20260101-000000.zip',
        'utterlog-backup-20260102-000000.zip',
      ]);
    });
  });
});
