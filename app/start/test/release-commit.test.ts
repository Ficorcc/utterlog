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
 *
 * 取来源的地方一律显式指定：服务器的升级流程带着 UTTERLOG_INSTALL_DIR 跑
 * 整套测试，来源写死的话，断言就取决于机器上碰巧有什么，而不是被测代码的行为。
 */
describe('提交号的读取', () => {
  test('读发布流程写下的文件', () => {
    const root = mkdtempSync(join(tmpdir(), 'utterlog-release-commit-'));
    mkdirSync(join(root, '.runtime'));
    writeFileSync(join(root, '.runtime/release.commit'), 'f6e73175a1b2c3d4e5f60718293a4b5c6d7e8f90\n');

    expect(readReleaseCommitFile(root)).toBe('f6e73175a1b2c3d4e5f60718293a4b5c6d7e8f90');
    expect(resolveBuildCommit({ roots: [root] })).toBe('f6e73175a1b2c3d4e5f60718293a4b5c6d7e8f90');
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
    expect(resolveBuildCommit({ roots: [root], useEnv: false, useGit: false })).toBe('');
  });

  test('内容不是提交号时不采信', () => {
    const root = mkdtempSync(join(tmpdir(), 'utterlog-release-commit-'));
    mkdirSync(join(root, '.runtime'));
    writeFileSync(join(root, '.runtime/release.commit'), 'not-a-commit\n');

    expect(readReleaseCommitFile(root)).toBe('');
    expect(resolveBuildCommit({ roots: [root], useEnv: false, useGit: false })).toBe('');
  });

  test('环境变量是文件之后的第二选择', () => {
    const root = mkdtempSync(join(tmpdir(), 'utterlog-release-commit-'));
    const previous = process.env.BUILD_COMMIT;
    process.env.BUILD_COMMIT = 'abc1234';
    try {
      expect(resolveBuildCommit({ roots: [root], useGit: false })).toBe('abc1234');
    } finally {
      if (previous === undefined) delete process.env.BUILD_COMMIT;
      else process.env.BUILD_COMMIT = previous;
    }
  });

  test('文件优先于环境变量', () => {
    const root = mkdtempSync(join(tmpdir(), 'utterlog-release-commit-'));
    mkdirSync(join(root, '.runtime'));
    const commit = '0123456789abcdef0123456789abcdef01234567';
    writeFileSync(join(root, '.runtime/release.commit'), `${commit}\n`);
    const previous = process.env.BUILD_COMMIT;
    process.env.BUILD_COMMIT = 'abc1234';
    try {
      expect(resolveBuildCommit({ roots: [root], useGit: false })).toBe(commit);
    } finally {
      if (previous === undefined) delete process.env.BUILD_COMMIT;
      else process.env.BUILD_COMMIT = previous;
    }
  });
});
