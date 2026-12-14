import { describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * 发布链路三道防线的行为测试：构建戳、发布锁、失败回滚。
 *
 * 这三道防线以前只有「grep 脚本源码里有没有这串字」的断言 —— 那种断言测的是
 * 实现细节，脚本改个写法就红，逻辑真坏了反而可能还是绿的。这里改成真跑脚本、
 * 真看结果：假远端（ssh 就地执行）、假 systemd、假 bun，脚本该拒绝就拒绝、
 * 该回滚就回滚。
 */

const REPO = join(import.meta.dir, '..', '..', '..');
const SCRIPTS = join(REPO, 'scripts');
const DEPLOY_SCRIPT = join(SCRIPTS, 'deploy-utterlog-bun.sh');
const FINGERPRINT_SCRIPT = join(SCRIPTS, 'bundle-fingerprint.sh');

const REAL_RSYNC = (() => {
  const found = spawnSync('sh', ['-c', 'command -v rsync'], { encoding: 'utf8' });
  return found.stdout.trim() || '/usr/bin/rsync';
})();

function runScript(
  script: string,
  args: string[] = [],
  options: { cwd?: string; env?: Record<string, string> } = {},
) {
  const result = spawnSync('bash', [script, ...args], {
    cwd: options.cwd ?? REPO,
    env: { ...process.env, ...options.env },
    encoding: 'utf8',
  });
  return {
    code: result.status ?? -1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

// ── 假命令目录 ──────────────────────────────────────────────────────
//
// 部署脚本要 ssh 到服务器、systemctl 重启服务、bun 装依赖。真机上跑不动，
// 这里用「假命令」把远端换成本机目录：ssh 把远端命令就地执行，rsync 丢掉
// -e 改成本地目录，systemctl 假装服务在跑，bun 什么都不做。
function writeFakeBin(dir: string) {
  mkdirSync(dir, { recursive: true });
  const write = (name: string, body: string) => {
    const path = join(dir, name);
    writeFileSync(path, body);
    chmodSync(path, 0o755);
  };

  write(
    'ssh',
    `#!/usr/bin/env bash
# 把「远端命令」就地执行：测试里没有真的服务器，远端就是本地目录。
set -uo pipefail
last="\${!#}"
if [ "$last" = "-s" ]; then exec bash -s; fi
exec bash -c "$last"
`,
  );

  write(
    'rsync',
    `#!/usr/bin/env bash
# 丢掉 -e（不真的走 ssh），把 user@host: 目标改成本地目录，其余交给真的 rsync。
set -uo pipefail
args=()
skip=0
for a in "$@"; do
  if [ "$skip" = 1 ]; then skip=0; continue; fi
  case "$a" in
    -e) skip=1; continue ;;
    *@*:/*) a="\${a#*:}" ;;
  esac
  args+=("$a")
done
exec ${REAL_RSYNC} "\${args[@]}"
`,
  );

  write(
    'systemctl',
    `#!/usr/bin/env bash
# 只回「服务在跑、用户为空」：远端按 root 处理。
case "\${1:-}" in
  show) exit 0 ;;
  is-active) exit 0 ;;
  *) exit 0 ;;
esac
`,
  );

  write(
    'sleep',
    `#!/usr/bin/env bash
# 只把健康检查的重试间隔（3 秒）变快：等发布锁的那两秒必须是真的，
# 否则本地那个「等锁」的循环会在远端锁超时之前就先放弃。
case "\${1:-}" in
  3) exit 0 ;;
esac
exec /bin/sleep "$@"
`,
  );

  write(
    'chown',
    `#!/usr/bin/env bash
exit 0
`,
  );

  write(
    'runuser',
    `#!/usr/bin/env bash
# 丢掉 runuser 的「-u 用户 --」前缀，直接跑后面的命令。
while [ "$#" -gt 0 ]; do
  case "$1" in
    -u) shift 2; continue ;;
    --) shift; break ;;
    *) break ;;
  esac
done
exec "$@"
`,
  );

  write(
    'getent',
    `#!/usr/bin/env bash
# macOS 没有 getent，这里补一个最小的。
if [ "\${1:-}" = passwd ] && [ "\${2:-}" = root ]; then
  printf 'root:x:0:0:root:%s:/bin/bash\n' "\${HOME:-/tmp}"
  exit 0
fi
exit 2
`,
  );

  // flock(1) 只有 util-linux 有；macOS 上没有时用等价替身，
  // CI（ubuntu）上用的是真的 flock。
  if (!spawnSync('sh', ['-c', 'command -v flock'], { encoding: 'utf8' }).stdout.trim()) {
    write(
      'flock',
      `#!/usr/bin/env bash
# util-linux flock(1) 的替身（只在系统没有 flock 时使用）。
# 只实现脚本用到的两种形态：flock -n <fd> 与 flock -w <秒> <fd>。
# 锁用「同 inode 的目录」表示：两个进程打开同一个锁文件 → 同一个锁目录。
set -uo pipefail
mode="blocking"
wait_seconds="0"
while [ "$#" -gt 0 ]; do
  case "$1" in
    -n) mode="nonblock"; shift ;;
    -w) wait_seconds="\${2:-0}"; shift 2 ;;
    -u) mode="unlock"; shift ;;
    -x|-s) mode="shared"; shift ;;
    --) shift; break ;;
    -*) shift ;;
    *) break ;;
  esac
done
fd="\${1:-9}"
if stat -c '%d:%i' "/dev/fd/$fd" >/dev/null 2>&1; then
  key="$(stat -c '%d:%i' "/dev/fd/$fd")"
else
  key="$(stat -f '%d:%i' "/dev/fd/$fd" 2>/dev/null || true)"
fi
[ -n "$key" ] || { echo "flock: 认不出 fd $fd" >&2; exit 1; }
lockdir="\${TMPDIR:-/tmp}/flock-standin-\${key//:/_}"
if [ "$mode" = "unlock" ]; then rm -rf "$lockdir" 2>/dev/null || true; exit 0; fi
holder="$PPID"
release() { rm -rf "$lockdir" 2>/dev/null || true; }
deadline=$(( $(date +%s) + wait_seconds ))
while :; do
  if mkdir "$lockdir" 2>/dev/null; then
    # 锁归「持有这个 fd 的进程」所有：它退出时释放。
    ( while kill -0 "$holder" 2>/dev/null; do /bin/sleep 0.2; done; release ) >/dev/null 2>&1 &
    exit 0
  fi
  if [ "$mode" = "nonblock" ]; then exit 1; fi
  if [ "$(date +%s)" -ge "$deadline" ]; then exit 1; fi
  /bin/sleep 0.2
done
`,
    );
  }
}

// ── 假部署环境 ──────────────────────────────────────────────────────

interface Harness {
  base: string;
  tree: string;
  remote: string;
  env: Record<string, string>;
}

/** 造一棵「本地源码树」：部署脚本从这里跑，dist 与源码都是假的。 */
function buildTree(tree: string) {
  mkdirSync(join(tree, 'scripts'), { recursive: true });
  cpSync(DEPLOY_SCRIPT, join(tree, 'scripts/deploy-utterlog-bun.sh'));
  cpSync(FINGERPRINT_SCRIPT, join(tree, 'scripts/bundle-fingerprint.sh'));
  cpSync(join(SCRIPTS, 'update-bun.sh'), join(tree, 'scripts/update-bun.sh'));

  mkdirSync(join(tree, 'app/start/src/backend'), { recursive: true });
  writeFileSync(join(tree, 'app/start/src/backend/index.ts'), 'export const build = 1;\n');
  mkdirSync(join(tree, 'app/start/dist'), { recursive: true });
  mkdirSync(join(tree, 'app/admin/src'), { recursive: true });
  writeFileSync(join(tree, 'app/admin/src/app.tsx'), 'export const Admin = 1;\n');
  mkdirSync(join(tree, 'app/admin/dist/client'), { recursive: true });
  writeFileSync(join(tree, 'app/admin/dist/client/index.html'), '<!doctype html><title>admin</title>\n');

  writeFileSync(join(tree, 'package.json'), '{"name":"utterlog-deploy-fixture","private":true}\n');
  writeFileSync(join(tree, 'bun.lock'), '{}\n');
  writeFileSync(join(tree, 'bunfig.toml'), '# fixture\n');
  writeFileSync(join(tree, 'CHANGELOG.md'), '# fixture\n');

  mkdirSync(join(tree, 'deploy/systemd'), { recursive: true });
  writeFileSync(join(tree, 'deploy/systemd/utterlog-update.path'), '# fixture\n');
  writeFileSync(join(tree, 'deploy/systemd/utterlog-update.service'), '# fixture\n');
}

/** 造一个「远端」目录：里面是上一版的产物。 */
function buildRemote(remote: string, healthCheck: 'fail' | 'slow-fail') {
  mkdirSync(join(remote, 'scripts'), { recursive: true });
  mkdirSync(join(remote, 'app'), { recursive: true });
  mkdirSync(join(remote, '.runtime'), { recursive: true });
  writeFileSync(join(remote, 'app/previous-marker.txt'), 'previous version\n');
  writeFileSync(join(remote, 'package.json'), '{"name":"utterlog-remote-fixture","private":true}\n');
  writeFileSync(join(remote, 'bun.lock'), '{}\n');
  writeFileSync(join(remote, '.env'), 'PORT=9260\n');

  // 健康检查永远不通过 —— 这就是「reject-health」钩子：
  // 让部署走到回滚分支，而不是部署成功。
  const body =
    healthCheck === 'slow-fail'
      ? '#!/usr/bin/env bash\n/bin/sleep 5\nexit 1\n'
      : '#!/usr/bin/env bash\nexit 1\n';
  writeFileSync(join(remote, 'scripts/check-host.sh'), body);
  chmodSync(join(remote, 'scripts/check-host.sh'), 0o755);
}

function makeHarness(healthCheck: 'fail' | 'slow-fail' = 'fail'): Harness {
  const base = mkdtempSync(join(tmpdir(), 'utterlog-deploy-'));
  const tree = join(base, 'tree');
  const remote = join(base, 'remote');
  const bin = join(base, 'bin');
  mkdirSync(tree, { recursive: true });
  writeFakeBin(bin);
  buildTree(tree);
  buildRemote(remote, healthCheck);

  // 远端的 bun：远端装依赖、查版本在测试里都不需要真的发生。
  const remoteBun = join(base, 'remote-bun');
  writeFileSync(remoteBun, '#!/usr/bin/env bash\nexit 0\n');
  chmodSync(remoteBun, 0o755);

  // ssh 私钥只要存在就行 —— 真的 ssh 一次也不会发生。
  const sshKey = join(base, 'id_ed25519');
  writeFileSync(sshKey, 'not-a-real-key\n');

  return {
    base,
    tree,
    remote,
    env: {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      UTTERLOG_DEPLOY_HOST: '127.0.0.1',
      UTTERLOG_DEPLOY_USER: 'root',
      UTTERLOG_DEPLOY_PATH: remote,
      UTTERLOG_APP_URL: 'https://deploy-fixture.invalid',
      UTTERLOG_SSH_KEY: sshKey,
      UTTERLOG_REMOTE_BUN: remoteBun,
      UTTERLOG_DEPLOY_LOCK_WAIT: '2',
    },
  };
}

/** 把当前源码树的指纹写进 dist 构建戳。 */
function stampTree(tree: string) {
  const fingerprint = runScript(FINGERPRINT_SCRIPT, [tree]).stdout.trim();
  writeFileSync(join(tree, 'app/start/dist/.build-stamp'), `${fingerprint}\n`);
  return fingerprint;
}

function deployScriptPath(tree: string) {
  return join(tree, 'scripts/deploy-utterlog-bun.sh');
}

class Running {
  out = '';
  err = '';
  constructor(readonly proc: ChildProcess) {
    proc.stdout?.on('data', (chunk) => {
      this.out += String(chunk);
    });
    proc.stderr?.on('data', (chunk) => {
      this.err += String(chunk);
    });
  }

  async waitFor(needle: string, timeoutMs: number) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.out.includes(needle) || this.err.includes(needle)) return true;
      if (this.proc.exitCode !== null) return false;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  }

  stop() {
    try {
      this.proc.kill('SIGTERM');
    } catch {
      // 进程可能已经退出。
    }
  }
}

// ── 1. 源码指纹 ─────────────────────────────────────────────────────

describe('源码指纹', () => {
  function sourceTree(root: string, marker: string) {
    mkdirSync(join(root, 'app/start/src/backend'), { recursive: true });
    mkdirSync(join(root, 'app/admin/src'), { recursive: true });
    writeFileSync(join(root, 'app/start/src/backend/index.ts'), `export const marker = '${marker}';\n`);
    writeFileSync(join(root, 'app/admin/src/app.tsx'), `export const admin = '${marker}';\n`);
  }

  test('改一个字符，指纹就变', () => {
    const base = mkdtempSync(join(tmpdir(), 'utterlog-fingerprint-'));
    const before = join(base, 'before');
    const after = join(base, 'after');
    sourceTree(before, 'v1');
    sourceTree(after, 'v2');

    const first = runScript(FINGERPRINT_SCRIPT, [before]).stdout.trim();
    const second = runScript(FINGERPRINT_SCRIPT, [after]).stdout.trim();

    expect(first.length).toBeGreaterThan(0);
    expect(second.length).toBeGreaterThan(0);
    expect(first).not.toBe(second);

    rmSync(base, { recursive: true, force: true });
  });

  test('内容相同、目录不同，指纹相同（指纹不能绑在路径上）', () => {
    const base = mkdtempSync(join(tmpdir(), 'utterlog-fingerprint-'));
    const one = join(base, 'one');
    const two = join(base, 'two');
    sourceTree(one, 'v1');
    sourceTree(two, 'v1');

    expect(runScript(FINGERPRINT_SCRIPT, [one]).stdout.trim()).toBe(
      runScript(FINGERPRINT_SCRIPT, [two]).stdout.trim(),
    );

    rmSync(base, { recursive: true, force: true });
  });

  test('同一棵树算两次，结果一样', () => {
    const base = mkdtempSync(join(tmpdir(), 'utterlog-fingerprint-'));
    sourceTree(base, 'v1');

    expect(runScript(FINGERPRINT_SCRIPT, [base]).stdout.trim()).toBe(
      runScript(FINGERPRINT_SCRIPT, [base]).stdout.trim(),
    );

    rmSync(base, { recursive: true, force: true });
  });

  test('被 source 时提供的是同一个函数', () => {
    const base = mkdtempSync(join(tmpdir(), 'utterlog-fingerprint-'));
    sourceTree(base, 'v1');

    const direct = runScript(FINGERPRINT_SCRIPT, [base]).stdout.trim();
    const viaSource = spawnSync(
      'bash',
      ['-c', `source ${JSON.stringify(FINGERPRINT_SCRIPT)}; bundle_fingerprint ${JSON.stringify(base)}`],
      { encoding: 'utf8' },
    );
    expect((viaSource.stdout ?? '').trim()).toBe(direct);

    rmSync(base, { recursive: true, force: true });
  });
});

// ── 2. --no-build 的构建戳拦截 ──────────────────────────────────────

describe('--no-build 的构建戳拦截', () => {
  test('指纹对不上：部署被挡下，退出码非零', () => {
    const harness = makeHarness();
    stampTree(harness.tree);
    // 源码改了一个字符，构建戳还停在旧指纹上。
    writeFileSync(
      join(harness.tree, 'app/start/src/backend/index.ts'),
      'export const build = 2;\n',
    );

    const result = runScript(deployScriptPath(harness.tree), ['--no-build', '--dry-run'], {
      cwd: harness.tree,
      env: harness.env,
    });

    expect(result.code).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain('源码在上次构建之后改过');

    rmSync(harness.base, { recursive: true, force: true });
  });

  test('指纹对得上：允许继续（dry-run 走完）', () => {
    const harness = makeHarness();
    stampTree(harness.tree);

    const result = runScript(deployScriptPath(harness.tree), ['--no-build', '--dry-run'], {
      cwd: harness.tree,
      env: harness.env,
    });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Dry run');

    rmSync(harness.base, { recursive: true, force: true });
  });

  test('没有构建戳：--no-build 直接拒绝', () => {
    const harness = makeHarness();

    const result = runScript(deployScriptPath(harness.tree), ['--no-build', '--dry-run'], {
      cwd: harness.tree,
      env: harness.env,
    });

    expect(result.code).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain('构建戳');

    rmSync(harness.base, { recursive: true, force: true });
  });
});

// ── 3. 发布锁 ───────────────────────────────────────────────────────

describe('发布锁', () => {
  test('第二个部署进程被挡在锁外', async () => {
    const harness = makeHarness('slow-fail');
    stampTree(harness.tree);

    const first = new Running(
      spawn('bash', [deployScriptPath(harness.tree), '--no-build'], {
        cwd: harness.tree,
        env: { ...process.env, ...harness.env },
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    );

    // 第一个进程拿到锁之后才发第二个 —— 否则测的是「谁先谁得」，
    // 不是「后来的被挡住」。
    const gotLock = await first.waitFor('已持有发布锁', 30000);
    expect(gotLock).toBe(true);

    const second = runScript(deployScriptPath(harness.tree), ['--no-build'], {
      cwd: harness.tree,
      env: harness.env,
    });

    expect(second.code).not.toBe(0);
    expect(`${second.stdout}${second.stderr}`).toContain('另一个发布任务正在进行');

    first.stop();
    rmSync(harness.base, { recursive: true, force: true });
  }, 60000);
});

// ── 4. 健康检查失败后的回滚 ─────────────────────────────────────────

describe('健康检查失败后的回滚', () => {
  test('上一版本被 mv 回去，而不是 cp -a 覆盖', () => {
    const harness = makeHarness('fail');
    stampTree(harness.tree);
    // 新版本带一个自己的标记文件，和上一版的标记文件区分开。
    writeFileSync(join(harness.tree, 'app/new-marker.txt'), 'new version\n');

    const result = runScript(deployScriptPath(harness.tree), ['--no-build'], {
      cwd: harness.tree,
      env: harness.env,
    });

    // 部署失败（健康检查没通过）必须以非零退出。
    expect(result.code).not.toBe(0);

    const rollbackDir = join(harness.remote, '.rollback');
    expect(existsSync(rollbackDir)).toBe(true);

    // 上一版本回到了 app/ 里。
    expect(existsSync(join(harness.remote, 'app/previous-marker.txt'))).toBe(true);
    // 新版本的内容不在 app/ 里（mv 回去的是上一份，不是 cp -a 叠上去的）。
    expect(existsSync(join(harness.remote, 'app/new-marker.txt'))).toBe(false);

    const rollbackEntries = readdirSync(rollbackDir);
    // 回滚点是被「搬」走的，不是被复制走的：还在就说明用的是 cp。
    expect(rollbackEntries.filter((name) => name.startsWith('app-prev-'))).toEqual([]);
    // 失败的那一份留在了 app-failed-* 里。
    expect(rollbackEntries.some((name) => name.startsWith('app-failed-'))).toBe(true);

    rmSync(harness.base, { recursive: true, force: true });
  }, 60000);
});
