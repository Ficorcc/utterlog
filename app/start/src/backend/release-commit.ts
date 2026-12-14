import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 运行中的这份代码对应哪个提交。
 *
 * 早先这里是直接在进程里跑 `git rev-parse HEAD`。生产上那条路走不通：
 * 发布目录的 .git 归 root:root（服务用户能写 .git 就等于能往 .git/hooks 里
 * 塞东西，下一次以 root 跑的 git 操作会把它当钩子执行），git 于是报
 * 「detected dubious ownership in repository at ...」并拒绝读 —— 服务拿不到
 * 提交号，/api/v1/health 的 commit 永远是空串。
 *
 * 空串的代价不小：升级脚本的健康检查拿这个字段跟目标提交比对（比对不上
 * 就判失败），于是每一次升级都会走到超时、回退，升级这条路等于不通。
 * 2026-12-14 在生产上验「一键升级」时撞的就是这个。
 *
 * 现在提交号由发布流程写进安装目录下的 .runtime/release.commit，
 * 应用直接读文件，不再依赖运行时能不能读 .git；git 只留作开发环境的兜底。
 */

const RELEASE_COMMIT_FILE = '.runtime/release.commit';

/** 提交号是十六进制串，7 到 40 位（短哈希到完整哈希都认）。 */
const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/i;

/** 取提交号时用到的几处来源。 */
export interface ReleaseCommitSources {
  /** 发布流程写下的提交号文件所在的目录（依次尝试）。 */
  roots?: string[];
  /** 是否读环境变量 BUILD_COMMIT。 */
  useEnv?: boolean;
  /** 是否退回 git（开发环境用得到，生产上读不到）。 */
  useGit?: boolean;
}

/**
 * 从一个目录读发布流程写下的提交号。
 *
 * 只看这一个目录：目录不存在、文件不存在、内容不是提交号，都读不到。
 */
export function readReleaseCommitFile(root: string): string {
  let raw = '';
  try {
    raw = readFileSync(join(root, RELEASE_COMMIT_FILE), 'utf8').trim();
  } catch {
    return '';
  }
  return COMMIT_PATTERN.test(raw) ? raw : '';
}

/**
 * 解析当前运行的代码对应的提交号。
 *
 * 顺序：发布流程写的文件 → 环境变量 → git。三者都拿不到就返回空串，
 * 调用方据此知道「这份代码对应哪个提交」暂时无从谈起。
 *
 * 来源由参数指定而不是写死：服务器的升级流程会带着 UTTERLOG_INSTALL_DIR
 * 跑测试，来源写死的话，测试里的临时目录就会被环境里的真目录盖过去 ——
 * 断言于是取决于机器上碰巧有什么，而不是取决于被测代码的行为。
 */
export function resolveBuildCommit(sources: ReleaseCommitSources = {}): string {
  const roots = sources.roots ?? defaultRoots();
  for (const root of roots) {
    const fromFile = readReleaseCommitFile(root);
    if (fromFile) return fromFile;
  }

  if (sources.useEnv !== false) {
    const fromEnv = (process.env.BUILD_COMMIT || '').trim();
    if (COMMIT_PATTERN.test(fromEnv)) return fromEnv;
  }

  if (sources.useGit !== false) return readCommitFromGit();

  return '';
}

/** 进程启动时用它：默认的来源顺序。 */
export function currentBuildCommit(): string {
  return resolveBuildCommit({ roots: defaultRoots() });
}

/** 候选的安装目录：环境变量里的 > 进程当前目录。 */
function defaultRoots(): string[] {
  const roots: string[] = [];
  const fromEnv = (process.env.UTTERLOG_INSTALL_DIR || '').trim();
  if (fromEnv) roots.push(fromEnv);
  roots.push(process.cwd());
  return roots;
}

/** 开发环境的兜底：仓库是自己的，git 读得到提交号。 */
function readCommitFromGit(): string {
  if (!Bun.which('git')) return '';
  try {
    const revision = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { stderr: 'ignore' });
    if (!revision.success) return '';
    const value = revision.stdout.toString().trim();
    return COMMIT_PATTERN.test(value) ? value : '';
  } catch {
    return '';
  }
}
