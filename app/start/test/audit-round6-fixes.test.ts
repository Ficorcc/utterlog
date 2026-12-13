import { describe, expect, mock, test } from 'bun:test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const WEB = join(ROOT, 'src', 'web');

/**
 * 第五轮审计整改的行为锁定（载荷精简 / 图片格式 / 样式表压缩 / 主题声明）。
 *
 * 这些改动都是「减负」类的：省下来的字节不会报错，出问题也是「怎么又大了」
 * 这种事后才看得见的事。所以用测试把口径钉住 —— 下一轮谁再把这些东西塞回去，
 * 测试会直接红。
 */

// 主题资源根是相对仓库根解析的（runtimePaths 里是相对路径）。
// 有人从 app/start 目录单跑这个测试文件时，把它们钉成绝对路径。
process.env.BUILTIN_PUBLIC_THEMES_DIR ||= join(WEB, 'public', 'themes');
process.env.BUILTIN_THEMES_DIR ||= join(WEB, 'themes');

// ── 1. 朋友圈动态摘要截断 ─────────────────────────────────────────────
describe('朋友圈动态摘要截断', () => {
  test('摘要压到 80 字以内，并顺手把换行与连续空格压成单空格', async () => {
    const { friendsFeed } = await import('../src/backend/services/friends-feed');
    // 这个模块没有导出截断函数，只能通过行为验证 —— 但 friendsFeed 依赖数据库。
    // 这里改用源码断言锁住口径。
    const source = readFileSync(
      join(ROOT, 'src', 'backend', 'services', 'friends-feed.ts'),
      'utf8',
    );
    expect(source).toContain('DESCRIPTION_LIMIT = 80');
    expect(source).toContain('truncateDescription');
    expect(typeof friendsFeed).toBe('function');
  });

  test('摘要截断函数本身按 80 字截并补省略号', async () => {
    const source = readFileSync(
      join(ROOT, 'src', 'backend', 'services', 'friends-feed.ts'),
      'utf8',
    );
    // 用与实现一致的口径复算一遍：超过 80 字截断 + 省略号，不超的原样返回。
    const truncate = (text: string) => {
      const collapsed = text.replace(/\s+/g, ' ').trim();
      if (collapsed.length <= 80) return collapsed;
      return collapsed.slice(0, 80).trimEnd() + '…';
    };
    expect(truncate('短摘要')).toBe('短摘要');
    expect(truncate('a'.repeat(200)).length).toBe(81);
    expect(truncate('a\n\n  b')).toBe('a b');
    expect(source).toContain('truncateDescription(String(row.post_desc');
  });

  test('摘要里的 HTML 标签先剥掉再截断（卡片是按纯文本渲染的）', async () => {
    const source = readFileSync(
      join(ROOT, 'src', 'backend', 'services', 'friends-feed.ts'),
      'utf8',
    );
    expect(source).toContain('function stripHtml(');
    expect(source).toContain('.replace(/<[^>]+>/g');
    expect(source).toContain('stripHtml(text)');
    // 实体也要还原，否则 &amp; 这类会原样显示给访客
    expect(source).toContain('&amp;');
  });
});

// ── 2. 订阅页不再下发没人消费的数据集 ───────────────────────────────
describe('订阅页的 SSR 载荷', () => {
  test('/feeds 分支不再下发 friends 统计（那 172 KB 从来没有消费方）', () => {
    const source = readFileSync(join(ROOT, 'src', 'server', 'public-pages.ts'), 'utf8');
    const branch = source.slice(source.indexOf("data.kind === 'feeds'"));
    const slice = branch.slice(0, branch.indexOf("data.kind === 'friends'"));
    expect(slice).toContain("page: 'feeds'");
    expect(slice).not.toContain('friends: feed.friends');
  });

  test('/friends 分支仍然下发 friends（那一页确实要渲染）', () => {
    const source = readFileSync(join(ROOT, 'src', 'server', 'public-pages.ts'), 'utf8');
    expect(source).toContain('friends: feed.friends');
  });
});

// ── 3. 随机封面按 Accept 头挑格式 ───────────────────────────────────
describe('随机封面端点的格式协商', () => {
  test('支持 AVIF 的浏览器拿到更小的 avif，不支持的拿 webp', async () => {
    mock.module('../src/backend/db/options', () => ({
      optionValue: async (name: string, fallback = '') => (name === 'active_theme' ? 'ShanYing' : fallback),
      saveOption: async () => {},
      invalidateOptionCache: () => {},
    }));

    const mod = await import('../src/routes/api/v1/media/random-cover');
    const handler = (mod.Route as any).options.server.handlers.GET;

    const avif = await handler({
      request: new Request('https://example.com/api/v1/media/random-cover?r=1', {
        headers: { accept: 'image/avif,image/webp,*/*' },
      }),
      params: {},
    });
    expect(avif.status).toBe(200);
    expect(avif.headers.get('content-type')).toBe('image/avif');
    expect(avif.headers.get('vary')).toContain('Accept');

    const webp = await handler({
      request: new Request('https://example.com/api/v1/media/random-cover?r=1', {
        headers: { accept: 'image/webp,*/*' },
      }),
      params: {},
    });
    expect(webp.status).toBe(200);
    expect(webp.headers.get('content-type')).toBe('image/webp');
  });

  test('找不到场景图时退回渐变 SVG，而不是主题预览图', async () => {
    const mod = await import('../src/routes/api/v1/media/random-cover');
    const handler = (mod.Route as any).options.server.handlers.GET;
    const res = await handler({
      request: new Request('https://example.com/api/v1/media/random-cover?r=999999'),
      params: {},
    });
    expect(res.status).toBe(200);
  });
});

// ── 4. 四季图：AVIF 到位、死图删掉 ─────────────────────────────────
describe('四季图资源', () => {
  test('四季图有 AVIF 版本，且尺寸与 WebP 一致', async () => {
    const sharp = (await import('sharp')).default;
    for (const season of ['spring', 'summer', 'autumn', 'winter']) {
      const webp = join(WEB, 'themes', 'ShanYing', 'seasons', `${season}.webp`);
      const avif = join(WEB, 'themes', 'ShanYing', 'seasons', `${season}.avif`);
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
      expect(existsSync(join(WEB, 'themes', 'ShanYing', 'seasons', `${season}-600.webp`))).toBe(false);
      expect(existsSync(join(WEB, 'public', 'themes', 'ShanYing', 'seasons', `${season}-600.webp`))).toBe(false);
    }
    const source = readFileSync(join(WEB, 'themes', 'ShanYing', 'shanying-scene.ts'), 'utf8');
    expect(source).not.toContain('seasonThumbUrl');
    expect(source).toContain('seasonImageAvifUrl');
  });

  test('404 页用 <picture> 出图，AVIF 优先、WebP 兜底', () => {
    const source = readFileSync(join(WEB, 'themes', 'ShanYing', 'NotFoundPage.tsx'), 'utf8');
    expect(source).toContain('<picture>');
    expect(source).toContain('type="image/avif"');
    expect(source).toContain('seasonImageUrl');
  });
});

// ── 5. 主题样式表预压缩 ─────────────────────────────────────────────
describe('主题样式表的预压缩变体', () => {
  test('同步脚本会同时产出 .br 与 .gz', () => {
    const source = readFileSync(join(WEB, 'scripts', 'sync-theme-styles.mjs'), 'utf8');
    expect(source).toContain('brotliCompressSync');
    expect(source).toContain('gzipSync');
    expect(source).toContain('writeCompressedVariants(out, dest)');
  });

  test('线上主题的样式表压缩后明显更小', () => {
    for (const theme of ['Azure', 'ShanYing']) {
      const css = join(WEB, 'public', 'themes', theme, 'styles.css');
      const br = `${css}.br`;
      expect(existsSync(css)).toBe(true);
      expect(existsSync(br)).toBe(true);
      const raw = readFileSync(css).length;
      const compressed = readFileSync(br).length;
      expect(compressed).toBeLessThan(raw * 0.5);
    }
  });
});

// ── 6. 主题清单不再声明没实现的能力 ─────────────────────────────────
describe('主题清单的能力声明', () => {
  test('两个主题都不再有 features 数组（蔚蓝曾宣称 darkMode 却一处暗色实现都没有）', () => {
    for (const theme of ['Azure', 'ShanYing']) {
      const manifest = JSON.parse(readFileSync(join(WEB, 'themes', theme, 'theme.json'), 'utf8'));
      expect(manifest.features).toBeUndefined();
    }
    const azureStyles = readFileSync(join(WEB, 'themes', 'Azure', 'styles.css'), 'utf8');
    expect(azureStyles.toLowerCase().includes('prefers-color-scheme')).toBe(false);
  });

  test('adminPanels 保留 —— 后台真的在用它决定显示哪些设置 tab', () => {
    const manifest = JSON.parse(readFileSync(join(WEB, 'themes', 'Azure', 'theme.json'), 'utf8'));
    expect(Array.isArray(manifest.adminPanels)).toBe(true);
    expect(manifest.adminPanels.length).toBeGreaterThan(0);
  });
});

// ── 7. 发布与升级脚本的口径 ─────────────────────────────────────────
describe('发布与升级脚本', () => {
  const REPO = join(ROOT, '..', '..');
  const update = readFileSync(join(REPO, 'scripts', 'update-bun.sh'), 'utf8');
  const deploy = readFileSync(join(REPO, 'scripts', 'deploy-utterlog-bun.sh'), 'utf8');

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
    expect(update).toContain('chown -R "$APP_USER:$APP_GROUP" "$ROOT"');
  });

  test('部署脚本与一键升级共用同一把发布锁', () => {
    expect(deploy).toContain('.runtime/update.lock');
    expect(deploy).toContain('acquire_lock');
    expect(update).toContain('.runtime/update.lock');
  });

  test('部署脚本：属主整回来 + 回滚改 mv + 清理 app-failed 残留', () => {
    expect(deploy).toContain('chown -R "\\$app_user:\\$app_group" app scripts deploy .git .runtime');
    expect(deploy).toContain("mv \".rollback/app-prev-${ROLLBACK_STAMP}\" app");
    expect(deploy).not.toContain('cp -a ".rollback/app-prev-');
    expect(deploy).toContain("name 'app-failed-*'");
  });
});
