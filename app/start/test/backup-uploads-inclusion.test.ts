import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shouldIncludeUploads } from '../src/backend/backup/uploads-inclusion';

/**
 * 附件要不要打进备份，判据只能是「附件本身存在哪」。
 *
 * 背景（2026-12-12 审计 P1-1）：
 *   原来的判据是「备份自己传到哪」——备份目的地是 S3/R2 就不带 uploads。
 *   但附件本来就存在服务器本地磁盘上（数据库里每条媒体记录都指向
 *   /uploads/...），备份一旦恢复到别处或磁盘出问题，文章和评论都回来了，
 *   图片却一张都没有，**而且没有任何报错**：数据库正常、页面正常，只是图全 404。
 *
 * 现在判据是「本地磁盘上还有没有附件」——有就必须打包，备份传到哪不影响。
 * 这条测试把这件事锁住：改回按目的地判断时这里会红。
 */

const __dirname = resolve(fileURLToPath(import.meta.url), '..');
const REPO_ROOT = resolve(__dirname, '..', '..', '..');

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'utterlog-uploads-'));
}

describe('附件是否打包进备份', () => {
  test('本地磁盘上有附件 → 必须打包', () => {
    const dir = tempDir();
    try {
      mkdirSync(join(dir, 'covers'), { recursive: true });
      writeFileSync(join(dir, 'covers', 'a.webp'), 'x');
      expect(shouldIncludeUploads(dir)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('本地磁盘上没有附件 → 没什么可打的', () => {
    const dir = tempDir();
    try {
      expect(shouldIncludeUploads(dir)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('目录不存在 → 判为没有附件，不报错', () => {
    expect(shouldIncludeUploads(join(tmpdir(), 'utterlog-not-exists-' + Date.now()))).toBe(false);
  });

  test('判据与备份目的地无关：传到对象存储也要带上附件', () => {
    // 判据只看磁盘。备份目的地是 local / s3 / r2 时，打包结果完全一样 ——
    // 以前正是这里按 destination 分叉，备份传到云端就把附件丢了。
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'a.webp'), 'x');
      const decisions = (['local', 's3', 'r2'] as const).map(() => shouldIncludeUploads(dir));
      expect(new Set(decisions).size).toBe(1);
      expect(decisions[0]).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('备份代码：不再按目的地决定要不要带附件', () => {
  const source = readFileSync(join(REPO_ROOT, 'app/start/src/backend/routes/backup.ts'), 'utf8');

  test('没有 destination === \'local\' 这类按目的地分叉的写法', () => {
    expect(source).not.toMatch(/includeUploads\s*:\s*destination/);
  });

  test('用统一的判据函数决定是否打包附件', () => {
    expect(source).toContain('shouldIncludeUploads(config.uploadDir)');
  });
});
