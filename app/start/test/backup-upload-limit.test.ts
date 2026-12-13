import { describe, expect, test } from 'bun:test';
import { MAX_BACKUP_UPLOAD_BYTES, importBackupFile } from '../src/backend/routes/backup';

/**
 * 上传入口的体积上限。
 *
 * 上传的备份包要整份读进内存解析，没有上限的话一个几百 MB 的上传就能把
 * 进程内存吃穿 —— 扩展包那边早就有 50MB 的限制，备份这边漏了。
 */
describe('backup upload limit', () => {
  test('rejects an upload larger than the limit before touching the database', async () => {
    const oversized = { size: MAX_BACKUP_UPLOAD_BYTES + 1 } as unknown as File;
    await expect(importBackupFile(oversized)).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
    });
  });

  test('the limit leaves room for the site’s own backups', () => {
    // 本站 uploads 约 126MB，系统自己产出的备份包也在这个量级 ——
    // 上限卡在扩展包那个 50MB 的话，「把备份传回来恢复」这条路直接被堵死。
    // 真正的解法是把上传改成先落盘、解析走文件流，而不是继续抬数字。
    expect(MAX_BACKUP_UPLOAD_BYTES).toBe(256 * 1024 * 1024);
    expect(MAX_BACKUP_UPLOAD_BYTES).toBeGreaterThan(200 * 1024 * 1024);
  });
});
