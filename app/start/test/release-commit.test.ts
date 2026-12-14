import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readReleaseCommitFile, resolveBuildCommit } from '../src/backend/release-commit';

/**
 * 运行中的代码对应哪个提交。
 *
 * 生产上的 .git 归 root:root，服务用户自己跑 git 会被拒（dubious ownership），
 * 所以提交号改由发布流程写进 .runtime/release.commit，应用直接读文件。
 * 读不到就报空串 —— 空串会让升级脚本的健康检查判失败，升级必然回退。
 */
describe('提交号的读取', () => {
  test('读发布流程写下的文件', () => {
    const root = mkdtempSync(join(tmpdir(), 'utterlog-release-commit-'));
    mkdirSync(join(root, '.runtime'));
    writeFileSync(join(root, '.runtime/release.commit'), 'f6e73175a1b2c3d4e5f60718293a4b5c6d7e8f90\n');

    expect(readReleaseCommitFile(root)).toBe('f6e73175a1b2c3d4e5f60718293a4b5c6d7e8f90');
    expect(resolveBuildCommit(root)).toBe('f6e73175a1b2c3d4e5f60718293a4b5c6d7e8f90');
  });

  test('短哈希也认', () => {
    const root = mkdtempSync(join(tmpdir(), 'utterlog-release-commit-'));
    mkdirSync(join(root, '.runtime'));
    writeFileSync(join(root, '.runtime/release.commit'), 'b206c840\n');

    expect(readReleaseCommitFile(root)).toBe('b206c840');
  });

  test('文件不存在就读不到', () => {
    const root = mkdtempSync(join(tmpdir(), 'utterlog-release-commit-'));

    expect(readReleaseCommitFile(root)).toBe('');
  });

  test('内容不是提交号时不采信', () => {
    const root = mkdtempSync(join(tmpdir(), 'utterlog-release-commit-'));
    mkdirSync(join(root, '.runtime'));
    writeFileSync(join(root, '.runtime/release.commit'), 'not-a-commit\n');

    expect(readReleaseCommitFile(root)).toBe('');
  });

  test('环境变量是文件之后的第二选择', () => {
    const root = mkdtempSync(join(tmpdir(), 'utterlog-release-commit-'));
    const previous = process.env.BUILD_COMMIT;
    process.env.BUILD_COMMIT = 'abc1234';
    try {
      expect(resolveBuildCommit(root)).toBe('abc1234');
    } finally {
      if (previous === undefined) delete process.env.BUILD_COMMIT;
      else process.env.BUILD_COMMIT = previous;
    }
  });
});
