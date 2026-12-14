import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * 静态守卫：部署配置、脚本与资源清单。
 *
 * 这些断言看的是「某个配置文件里有没有某一行」「某个文件在不在」——
 * 天然是静态检查，属于 lint 而不是测试。跑法：bun run test:lint。
 */

const REPO_ROOT = resolve(import.meta.dir, '..', '..', '..');
const WEB = join(REPO_ROOT, 'app/start/src/web');

describe('Caddy 模板：客户端 IP 只认反代盖的', () => {
  /**
   * 反代必须只认自己盖上去的真实客户端 IP。
   *
   * 背景（2026-12-12 审计实测复现）：
   *   app/start/src/backend/request-ip.ts 按 eo-client-ip → true-client-ip →
   *   x-real-ip → cf-connecting-ip → x-forwarded-for 的顺序，取第一个存在的头
   *   当访客 IP。而访客自带这些头、反代原样透传时，IP 就成了访客说了算：
   *   实测一次带 EO-Client-IP 的 /track 上报，ul_access_logs 里立刻多出一行
   *   ip=203.0.113.77。后果是后台登录 10 次/分的爆破限流、评论垃圾阈值、
   *   IP 封禁、属地统计全部形同虚设。
   *
   * 修法在反代这一层（现网 /etc/frankenphp/Caddyfile 与仓库里的两份模板）：
   * 把访客自带的伪造头摘掉，再把真实对端 IP 盖上去。
   *
   * 现网那份 Caddyfile 在仓库之外，所以这里锁住仓库里的模板 —— 模板被改回
   * 去，下次照着模板改现网就会把漏洞带回去。
   */
  const TEMPLATES = [
    'deploy/caddy/Caddyfile',
    'deploy/Caddyfile.example',
  ];

  /** 这些头都能被访客伪造成自己的 IP，必须在反代里摘掉。 */
  const SPOOFABLE = ['EO-Client-IP', 'True-Client-IP', 'CF-Connecting-IP'];

  /** 反代必须自己盖上真实 IP，不能沿用访客带来的。 */
  const REQUIRED_SET = ['X-Real-IP', 'X-Forwarded-For'];

  for (const template of TEMPLATES) {
    describe(template, () => {
      const config = readFileSync(join(REPO_ROOT, template), 'utf8');

      test('摘掉可伪造的 CDN 头', () => {
        for (const header of SPOOFABLE) {
          expect(config).toContain(`header_up -${header}`);
        }
      });

      test('用反代看到的真实对端 IP 盖回去', () => {
        for (const header of REQUIRED_SET) {
          expect(config).toMatch(new RegExp(`header_up ${header} \\{remote_host\\}`));
        }
      });

      test('每个反代到应用的块都做了同样的处理', () => {
        const proxyBlocks = config.split('reverse_proxy 127.0.0.1:9260').length - 1;
        expect(proxyBlocks).toBeGreaterThan(0);
        for (const header of [...SPOOFABLE, ...REQUIRED_SET]) {
          const count = (config.match(new RegExp(`header_up -?${header}\\b`, 'g')) || []).length;
          expect(count).toBe(proxyBlocks);
        }
      });
    });
  }
});

describe('朋友圈动态摘要截断', () => {
  const source = readFileSync(join(REPO_ROOT, 'app/start/src/backend/services/friends-feed.ts'), 'utf8');

  test('摘要压到 80 字以内', () => {
    expect(source).toContain('DESCRIPTION_LIMIT = 80');
    expect(source).toContain('truncateDescription');
  });

  test('截断函数按 80 字截并补省略号', () => {
    expect(source).toContain('truncateDescription(String(row.post_desc');
  });

  test('摘要里的 HTML 标签先剥掉再截断（卡片是按纯文本渲染的）', () => {
    expect(source).toContain('function stripHtml(');
    expect(source).toContain('.replace(/<[^>]+>/g');
    expect(source).toContain('stripHtml(text)');
    // 实体也要还原，否则 &amp; 这类会原样显示给访客
    expect(source).toContain('&amp;');
  });
});

describe('订阅页的 SSR 载荷', () => {
  const source = readFileSync(join(REPO_ROOT, 'app/start/src/server/public-pages.ts'), 'utf8');

  test('/feeds 分支不再下发 friends 统计（那 172 KB 从来没有消费方）', () => {
    const branch = source.slice(source.indexOf("data.kind === 'feeds'"));
    const slice = branch.slice(0, branch.indexOf("data.kind === 'friends'"));
    expect(slice).toContain("page: 'feeds'");
    expect(slice).not.toContain('friends: feed.friends');
  });

  test('/friends 分支仍然下发 friends（那一页确实要渲染）', () => {
    expect(source).toContain('friends: feed.friends');
  });
});

describe('四季图资源', () => {
  test('四季图有 AVIF 版本，且尺寸与 WebP 一致', async () => {
    const sharp = (await import('sharp')).default;
    for (const season of ['spring', 'summer', 'autumn', 'winter']) {
      const webp = join(WEB, 'themes/ShanYing/seasons', `${season}.webp`);
      const avif = join(WEB, 'themes/ShanYing/seasons', `${season}.avif`);
      expect(existsSync(webp)).toBe(true);
      expect(existsSync(avif)).toBe(true);
      const a = await sharp(webp).metadata();
      const b = await sharp(avif).metadata();
      expect(b.width).toBe(a.width);
      expect(b.height).toBe(a.height);
      // AVIF 必须真的更小，否则这个转换没有意义
      expect(statSync(avif).size).toBeLessThan(statSync(webp).size);
    }
  });

  test('没人引用的 -600 缩略图已经删掉（原来 4 张共 318 KB）', () => {
    for (const season of ['spring', 'summer', 'autumn', 'winter']) {
      expect(existsSync(join(WEB, 'themes/ShanYing/seasons', `${season}-600.webp`))).toBe(false);
      expect(existsSync(join(WEB, 'public/themes/ShanYing/seasons', `${season}-600.webp`))).toBe(false);
    }
    const source = readFileSync(join(WEB, 'themes/ShanYing/shanying-scene.ts'), 'utf8');
    expect(source).not.toContain('seasonThumbUrl');
    expect(source).toContain('seasonImageAvifUrl');
  });

  test('404 页用 <picture> 出图，AVIF 优先、WebP 兜底', () => {
    const source = readFileSync(join(WEB, 'themes/ShanYing/NotFoundPage.tsx'), 'utf8');
    expect(source).toContain('<picture>');
    expect(source).toContain('type="image/avif"');
    expect(source).toContain('seasonImageUrl');
  });
});

describe('主题样式表的预压缩变体', () => {
  test('同步脚本会同时产出 .br 与 .gz', () => {
    const source = readFileSync(join(WEB, 'scripts/sync-theme-styles.mjs'), 'utf8');
    expect(source).toContain('brotliCompressSync');
    expect(source).toContain('gzipSync');
    expect(source).toContain('writeCompressedVariants(out, dest)');
  });

  test('线上主题的样式表压缩后明显更小', () => {
    for (const theme of ['Azure', 'ShanYing']) {
      const css = join(WEB, 'public/themes', theme, 'styles.css');
      const br = `${css}.br`;
      expect(existsSync(css)).toBe(true);
      expect(existsSync(br)).toBe(true);
      const raw = statSync(css).size;
      const compressed = statSync(br).size;
      expect(compressed).toBeLessThan(raw * 0.5);
    }
  });
});

describe('主题清单的能力声明', () => {
  test('两个主题都不再有 features 数组（蔚蓝曾宣称 darkMode 却一处暗色实现都没有）', () => {
    for (const theme of ['Azure', 'ShanYing']) {
      const manifest = JSON.parse(readFileSync(join(WEB, 'themes', theme, 'theme.json'), 'utf8'));
      expect(manifest.features).toBeUndefined();
    }
    const azureStyles = readFileSync(join(WEB, 'themes/Azure/styles.css'), 'utf8');
    expect(azureStyles.toLowerCase().includes('prefers-color-scheme')).toBe(false);
  });

  test('adminPanels 保留 —— 后台真的在用它决定显示哪些设置 tab', () => {
    const manifest = JSON.parse(readFileSync(join(WEB, 'themes/Azure/theme.json'), 'utf8'));
    expect(Array.isArray(manifest.adminPanels)).toBe(true);
    expect(manifest.adminPanels.length).toBeGreaterThan(0);
  });
});

describe('主题的版本号', () => {
  test('改过样式表之后版本号必须升，否则线上样式表不会刷新', () => {
    const manifest = JSON.parse(readFileSync(join(WEB, 'themes/Azure/theme.json'), 'utf8'));
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    // 动效守卫是在 2.1.2 之后加的，版本号必须已经越过它
    const [major, minor, patch] = manifest.version.split('.').map(Number);
    const past = major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patch > 2)));
    expect(past).toBe(true);
  });
});

describe('发布与升级脚本', () => {
  const update = readFileSync(join(REPO_ROOT, 'scripts/update-bun.sh'), 'utf8');
  const deploy = readFileSync(join(REPO_ROOT, 'scripts/deploy-utterlog-bun.sh'), 'utf8');

  test('一键升级：版本没变就跳过构建与重启', () => {
    expect(update).toContain('if [ "$NEW_REV" = "$OLD_REV" ]');
    expect(update).toContain('跳过构建与重启');
  });

  test('一键升级：日志不再写进发布目录', () => {
    expect(update).toContain('LOG_FILE="${UTTERLOG_UPDATE_LOG:-/var/log/utterlog/upgrade.log}"');
    expect(update).not.toContain('$ROOT/uploads/upgrade.log');
  });

  test('一键升级：工作树有另一条发布路径的改动时不再直接拒绝，而是先还原', () => {
    expect(update).toContain('git reset --hard "$OLD_REV"');
    expect(update).not.toContain("ERROR 源码存在未提交修改");
  });

  test('一键升级：切完产物把属主整回服务用户', () => {
    // 构建出来的产物与切走的旧产物都要换回服务用户属主
    expect(update).toContain('chown -R "$APP_USER:$APP_GROUP" "$STAGE"');
    expect(update).toContain('chown -R "$APP_USER:$APP_GROUP" "$PREVIOUS"');
  });

  test('部署脚本与一键升级共用同一把发布锁', () => {
    expect(deploy).toContain('.runtime/update.lock');
    expect(deploy).toContain('acquire_lock');
    expect(update).toContain('.runtime/update.lock');
  });

  test('部署脚本：属主整回来 + 回滚改 mv + 清理 app-failed 残留', () => {
    // .git 故意不在 chown 列表里：服务用户能写 .git 就等于能往 .git/hooks 里塞东西
    expect(deploy).toContain('chown -R "\\$app_user:\\$app_group" app scripts deploy .runtime');
    expect(deploy).toContain("mv \".rollback/app-prev-${ROLLBACK_STAMP}\" app");
    expect(deploy).not.toContain('cp -a ".rollback/app-prev-');
    expect(deploy).toContain("name 'app-failed-*'");
  });

  test('一键升级：换产物前后都要写下当前代码对应的提交号', () => {
    expect(update).toContain('write_release_commit "$NEW_REV"');
    expect(update).toContain('write_release_commit "$OLD_REV"');
  });

  test('应用不再靠运行时 git 拿提交号', () => {
    // 生产上的 .git 归 root:root，服务用户自己跑 git 会被拒（dubious ownership），
    // 提交号会一直是空串 —— 而升级脚本的健康检查正是拿这个值跟目标提交比对，
    // 比对不上就一直判失败，升级必然回退。
    const index = readFileSync(join(REPO_ROOT, 'app/start/src/backend/index.ts'), 'utf8');
    expect(index).not.toContain("'git', 'rev-parse', 'HEAD'");
    expect(index).toContain('currentBuildCommit()');
  });
});
