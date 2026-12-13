import { describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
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

describe('backup retention', () => {
  test('removes old backups of any format and keeps unrelated files', async () => {
    await withBackupDir(async (dir) => {
      await writeFile(join(dir, 'utterlog-backup-20260101-000000.zip'), 'a');
      await writeFile(join(dir, 'db-20260101.sql'), 'b');
      await writeFile(join(dir, 'utterlog-backup-20260102.tar.gz'), 'c');
      await writeFile(join(dir, 'notes.txt'), 'keep');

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
      await writeFile(join(dir, 'utterlog-backup-20260101-000000.zip'), 'a');
      await writeFile(join(dir, 'utterlog-backup-20260102-000000.zip'), 'b');
      const deleted = cleanupOldBackups(10);
      expect(deleted).toBe(0);
      expect((await readdir(dir)).sort()).toEqual([
        'utterlog-backup-20260101-000000.zip',
        'utterlog-backup-20260102-000000.zip',
      ]);
    });
  });
});
