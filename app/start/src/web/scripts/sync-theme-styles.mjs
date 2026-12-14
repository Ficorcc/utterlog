#!/usr/bin/env bun
/**
 * 把 themes/<T>/{styles.css,theme.json,screenshot.svg} 同步到 public/themes/<T>/
 *
 * 为什么要这个 script：
 *   1. TanStack Start 通过 `<link rel="stylesheet" href="/themes/<T>/styles.css">`
 *      加载，URL 必须落在 public/ 下才能由 TanStack Start 静态服务命中。
 *   2. 主题 source（开发者编辑入口）放在 themes/<T>/{styles.css,theme.json}。
 *   3. public 中必须是真实文件，不能依赖部署后可能失效的跨目录 symlink；
 *      否则会导致主题资源 404。
 *   4. source 是唯一编辑入口，本 script 把改动同步到 public。Bun
 *      `predev` / `prebuild` 钩子自动跑，改完 source 启动 dev / build 时
 *      自动同步，不会忘。
 *
 * ── 构建期内联 @import（2026-08-17 加）─────────────────────────────
 *
 * 主题样式表是**运行时**由浏览器直接取的裸文件，不进 Vite 依赖图。所以
 * 里面写 `@import "../_base/x.css"` 不会被任何打包器内联，只会退化成浏览器
 * 的**串行**请求 —— globals.css 顶部那段注释记着这个坑的实测数字：比同批
 * <link> 晚 630ms 才开始下载。
 *
 * 但主题又确实需要共享一份博客组件基线（WordPress 的主题各自带完整样式表，
 * 靠的是主题框架在构建期拼装，不是浏览器现拼）。所以在这里做：同步时把
 * 本地相对路径的 @import 递归展开成真实内容，产出仍然是**单文件**，浏览器
 * 只看到一个 <link>、零额外请求。
 *
 * 规则：
 *   - 只内联**相对路径**的本地文件（./ 或 ../ 开头）。远程 URL 的 @import
 *     原样保留在原位 —— CSS 规范要求 @import 必须在所有规则之前，展开本地
 *     import 时会把它们提到最前面。
 *   - 递归展开，用 seen 集合防循环引用。
 *   - 找不到的文件直接报错退出：静默跳过会让主题少一半样式还构建成功。
 *
 * 目录约定：`_` 开头的目录不是主题（如 _base/），不参与同步，也不会被
 * theme registry 认作可选主题。
 *
 * 同步对象：
 *   - styles.css —— 主题样式（本地 @import 展开后写入），另存 .br / .gz 预压缩变体
 *   - theme.json —— 主题清单（含 adminPanels 决定后台显示哪些设置 tab）
 *     只改 source 不同步的话后台 tab 一直不出现（运行时读 public 那份旧
 *     manifest）。
 *   - screenshot.svg —— 主题截图（后台主题选择页展示用，原样复制）
 *
 * 行为：
 *   - 跳过：source 不存在 → 警告但不退出
 *   - 跳过：展开后内容与 public 一致 → 静默跳过（避免 mtime 抖动触发 watcher）
 *   - 写入：内容不一致或 public 不存在 → 写入（目录不存在时自动创建）
 *   - 报错：样式内容变了但 theme.json 的 version 没升 → 退出码 1（缓存打散防呆）
 *     样式表以 /themes/<T>/styles.css?v=<version> 加载，带 ?v= 的响应是
 *     immutable 一年，version 不变就等于老访客永远拿旧样式。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..'); // app/start/src/web/
const SRC_DIR = join(ROOT, 'themes');
const PUBLIC_DIR = join(ROOT, 'public', 'themes');

if (!existsSync(SRC_DIR)) {
  console.warn(`[sync-theme-styles] missing ${SRC_DIR}, skip`);
  process.exit(0);
}

/** 匹配一整条 @import 语句；捕获引号里的目标 */
const IMPORT_RE = /^[ \t]*@import\s+(?:url\()?["']([^"']+)["']\)?[^;]*;[ \t]*\r?\n?/gm;

/**
 * 递归展开本地 @import。返回 { css, remoteImports }：
 * remoteImports 是需要保留在文件最前面的远程 @import 原文。
 */
function inlineImports(filePath, seen = new Set()) {
  const real = resolve(filePath);
  if (seen.has(real)) {
    // 循环引用：第二次遇到同一个文件时展开成空，不报错也不死循环
    return { css: '', remoteImports: [] };
  }
  seen.add(real);

  const raw = readFileSync(real, 'utf8');
  const remoteImports = [];
  const baseDir = dirname(real);

  const css = raw.replace(IMPORT_RE, (stmt, target) => {
    if (!target.startsWith('./') && !target.startsWith('../')) {
      // 远程或裸模块说明符：原样留着，稍后提到文件最前面
      remoteImports.push(stmt.trim());
      return '';
    }
    const child = join(baseDir, target);
    if (!existsSync(child)) {
      console.error(`[sync-theme-styles] ✗ ${real} 引用了不存在的 ${target}`);
      process.exit(1);
    }
    const inner = inlineImports(child, seen);
    remoteImports.push(...inner.remoteImports);
    return `/* ↓↓ 构建期内联自 ${target} ↓↓ */\n${inner.css}\n/* ↑↑ ${target} 结束 ↑↑ */\n`;
  });

  return { css, remoteImports };
}

const themes = readdirSync(SRC_DIR).filter((name) => {
  if (name.startsWith('_')) return false; // _base/ 之类不是主题
  return statSync(join(SRC_DIR, name)).isDirectory();
});

/** 原样复制的文件（不做 @import 展开） */
const SYNC_FILES = ['theme.json', 'screenshot.svg'];
let written = 0;
let skipped = 0;

/**
 * 预压缩变体：同一份 CSS 再存一份 .br 与 .gz。
 *
 * 主题样式表是裸文件由浏览器直接取的，不进打包器 → 打包器的压缩完全不沾边。
 * 而主题样式表本身有 200KB 量级（蔚蓝 230KB），每次访问都要原样下载一遍。
 * 运行时那条路由（routes/themes/$.ts）本来就会按 Accept-Encoding 去取
 * 同名 .br / .gz（backend/static/response.ts 的 fileResponse 就是这么做的），
 * 缺的只是把这两个文件生成出来。
 *
 * brotli 质量 11、gzip 质量 9：这两个文件只在内容变化时重写，跑一次
 * 几十毫秒，不值得为了省时间降质量。
 */
function writeCompressedVariants(css, dest) {
  const gzip = gzipSync(Buffer.from(css, 'utf8'), { level: 9 });
  // gzip 头第 10 个字节是「操作系统」：macOS 写 0x13、Linux 写 0x03。
  // 内容一样、只有这一个字节不同，但 git 看二进制文件就是「变了」——
  // 于是同一份 CSS 在开发机和服务器上各生成一次，工作树就永远脏着：
  // 服务器上的 git 账本对不上 HEAD，升级脚本每跑一次都先 reset 一遍工作树。
  // 这里把这一字节固定成 255（未知），两边生成的字节就完全一致了。
  gzip[9] = 255;
  const variants = [
    { suffix: '.br', bytes: brotliCompressSync(Buffer.from(css, 'utf8'), { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }) },
    { suffix: '.gz', bytes: gzip },
  ];
  for (const variant of variants) {
    const target = dest + variant.suffix;
    let same = false;
    if (existsSync(target)) {
      try {
        same = readFileSync(target).equals(variant.bytes);
      } catch {
        same = false;
      }
    }
    if (same) continue;
    writeFileSync(target, variant.bytes);
  }
}

function syncTheme(srcDir, name) {
  // ---- styles.css：展开本地 @import 后写入（远程 @import 提到最前）----
  const cssSrc = join(srcDir, name, 'styles.css');
  if (existsSync(cssSrc)) {
    const { css, remoteImports } = inlineImports(cssSrc);
    const head = [...new Set(remoteImports)];
    const out = (head.length ? head.join('\n') + '\n' : '') + css;

    const dest = join(PUBLIC_DIR, name, 'styles.css');
    let same = false;
    if (existsSync(dest)) {
      try { same = readFileSync(dest, 'utf8') === out; } catch { /* 写就是了 */ }
    }

    // ---- 缓存打散防呆：样式变了，version 必须跟着变 ----
    //
    // 主题样式表是以 /themes/<T>/styles.css?v=<version> 加载的，而带 ?v= 的
    // 响应是 immutable 一年（见 routes/themes/$.ts）。样式内容变了而 version
    // 没变 → URL 没变 → 老访客一直用一年前的旧 CSS，硬刷新也没用。
    //
    // 2026-12-06 的提交 23017c65 改了共享的 _base/blog-components.css，Azure
    // 与 Renascent 两个主题的展开结果跟着变了（sync 时连带重写了 public），
    // 但两个 theme.json 的 version 都没升 —— 这两个主题的老访客就一直看着
    // 旧样式。下面这段就是拦这种情况的。
    // （Renascent 已于 2026-12-12 从仓库移除，这里保留原文作为当时的案例记录。）
    //
    // 判据：public 里的 CSS 是「上次同步的那份」，public 的 theme.json 是
    // 「上次同步时的版本号」。新的展开结果与 public 不一致（= 样式变了），
    // 而 source 的 version 仍等于 public 的 version（= 版本号没升）→ 报错退出。
    if (!same && existsSync(dest)) {
      const readVersion = (file) => {
        try { return String(JSON.parse(readFileSync(file, 'utf8')).version || ''); } catch { return ''; }
      };
      const srcVersion = readVersion(join(srcDir, name, 'theme.json'));
      const pubVersion = readVersion(join(PUBLIC_DIR, name, 'theme.json'));
      if (srcVersion && pubVersion && srcVersion === pubVersion) {
        console.error(
          `[sync-theme-styles] ✗ 主题 ${name} 的样式变了，但 theme.json 的 version 还是 ${srcVersion}\n` +
          `    样式表走 /themes/${name}/styles.css?v=${srcVersion} 加载，带 ?v= 的响应是 immutable 一年。\n` +
          `    version 不变 = URL 不变 = 老访客继续用旧样式，硬刷新也没用。\n` +
          `    请先把 themes/${name}/theme.json 的 version 升一档，再重新跑本脚本。`,
        );
        process.exit(1);
      }
    }

    if (same) {
      skipped++;
    } else {
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, out, 'utf8');
      written++;
      const note = head.length ? `（保留 ${head.length} 条远程 @import）` : '';
      console.log(`[sync-theme-styles] ${name}/styles.css: src → public ${note}`);
    }

    // 预压缩变体：内容没变也要保证它们在（第一次跑、或上次的 .br 是旧内容）。
    writeCompressedVariants(out, dest);
  }

  // ---- theme.json / screenshot.svg：原样复制 ----
  // theme.json 含 adminPanels，决定后台显示哪些设置 tab。运行时读的是
  // public 这份，只改 source 不同步的话后台 tab 一直不出现。
  for (const file of SYNC_FILES) {
    const src = join(srcDir, name, file);
    const dest = join(PUBLIC_DIR, name, file);
    if (!existsSync(src)) continue;
    const content = readFileSync(src, 'utf8');
    let same = false;
    if (existsSync(dest)) {
      try { same = readFileSync(dest, 'utf8') === content; } catch { /* 写就是了 */ }
    }
    if (same) {
      skipped++;
    } else {
      // Make sure public/themes/<T>/ exists (it does by convention but be safe).
      // Use copyFileSync — if dest is a symlink, this will overwrite the link
      // target, which is what we want when migrating away from symlink layout.
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(src, dest);
      written++;
      console.log(`[sync-theme-styles] ${name}/${file}: src → public`);
    }
  }
}

for (const t of themes) {
  syncTheme(SRC_DIR, t);
}

if (written === 0) {
  console.log(`[sync-theme-styles] all ${skipped} file(s) up-to-date`);
}
