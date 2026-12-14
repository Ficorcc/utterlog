import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * 静态守卫：后台源码里的约定。
 *
 * 这些断言看的是「某个文件里有没有写某几行」「某个目录结构对不对」——
 * 没有运行时行为可断言，属于 lint 而不是测试。跑法：bun run test:lint。
 */

const REPO_ROOT = resolve(import.meta.dir, '..', '..', '..');
const ADMIN_SRC = join(REPO_ROOT, 'app/admin/src');

function walk(dir: string, out: string[] = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (path.endsWith('.tsx')) out.push(path);
  }
  return out;
}

const adminFiles = walk(ADMIN_SRC).map((path) => ({ path, src: readFileSync(path, 'utf8') }));

/** 匹配单个 <Button ...>…</Button>（不跨嵌套）。 */
const BUTTON = /<Button\b(?:(?!<\/Button>|<Button\b).)*?(?:<\/Button>|\/>)/gs;

describe('行内图标按钮不再手写颜色类，一律走 RowAction', () => {
  test('没有手写语义色的行内图标按钮', () => {
    const offenders: string[] = [];
    for (const { path, src } of adminFiles) {
      if (path.includes('row-actions.tsx')) continue;  // 组件自己要写颜色
      for (const match of src.match(BUTTON) || []) {
        const isRowIcon = /size="icon(-sm|-xs)?"/.test(match) && /variant="ghost"/.test(match);
        const handWrittenColor = /hover:text-(destructive|primary|emerald|amber)/.test(match);
        if (isRowIcon && handWrittenColor) {
          offenders.push(`${path.replace(ADMIN_SRC + '/', '')}: ${match.replace(/\s+/g, ' ').slice(0, 90)}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  test('删除类操作都标了 danger —— 破坏性动作不能是默认色', () => {
    const wrong: string[] = [];
    for (const { path, src } of adminFiles) {
      if (path.includes('row-actions.tsx')) continue;
      // <RowAction ... icon={Trash2} ... /> 必须带 tone="danger"
      for (const match of src.match(/<RowAction\b[^>]*\/>/gs) || []) {
        if (/icon=\{Trash2\}/.test(match) && !/tone="danger"/.test(match)) {
          wrong.push(`${path.replace(ADMIN_SRC + '/', '')}: ${match.replace(/\s+/g, ' ').slice(0, 80)}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  test('每个 RowAction 都有 title —— 纯图标按钮没有标签等于没有无障碍', () => {
    const missing: string[] = [];
    for (const { path, src } of adminFiles) {
      for (const match of src.match(/<RowAction\b[^>]*\/>/gs) || []) {
        if (!/title=/.test(match)) {
          missing.push(`${path.replace(ADMIN_SRC + '/', '')}: ${match.replace(/\s+/g, ' ').slice(0, 80)}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});

describe('RowAction 组件本身', () => {
  const src = readFileSync(join(ADMIN_SRC, 'components/ui/row-actions.tsx'), 'utf8');

  test('色调档位齐全，且删除必须是 danger', () => {
    for (const tone of ['default', 'danger', 'success', 'warning', 'muted']) {
      expect(src).toContain(`${tone}:`);
    }
    // 平时灰、hover 才显语义色：一行并排四五个按钮，全彩会让整张表看不清内容
    expect(src).toContain("danger: 'text-muted-foreground hover:text-destructive");
    // 预设里删除固定 danger，别让调用方自己挑
    expect(src).toContain("delete: { icon: Trash2, tone: 'danger' as const }");
  });

  test('onClick 收得下 event —— 可点击卡片里要 stopPropagation', () => {
    expect(src).toContain('onClick?: (event: MouseEvent<HTMLButtonElement>) => void');
    // Playlists 的卡片整体可点，两个按钮必须能阻止冒泡
    const playlists = readFileSync(join(ADMIN_SRC, 'pages/Playlists.tsx'), 'utf8');
    expect(playlists).toContain('e.stopPropagation()');
  });
});

describe('后台 Tabs 的选中态', () => {
  // 后台 Tabs 的选中态曾经整体失效：样式写的是 `data-[selected]:`，而 Base UI
  // 的 Tabs.Tab 实际输出的是 `aria-selected` —— 属性选择器匹配不上，所有 tab
  // 看起来都是未选中的，而且这种失效不会报任何错。这里从源码层面守住。
  const tabsComponent = readFileSync(join(ADMIN_SRC, 'components/ui/shadcn/tabs.tsx'), 'utf8');
  const settingsPage = readFileSync(join(ADMIN_SRC, 'pages/Settings.tsx'), 'utf8');

  test('基础 Tabs 组件覆盖 aria-selected，不只写 data-[selected]', () => {
    expect(tabsComponent).toContain('aria-selected:');
    // 两种前缀都留着：换库或库改属性时不至于又静默失效
    expect(tabsComponent).toContain('data-[selected]:');
  });

  test('设置页的 tab 选中态由 activeTab 判断，不依赖组件库属性', () => {
    // 这一页九个 tab，选中态失效很难一眼看出来，所以直接用自己管理的 state
    expect(settingsPage).toContain("const selected = activeTab === tab.id || (activeTab === 'plugins' && tab.id === 'tools');");
    // 选中时必须有可见的视觉差异：主色 + 下边框
    expect(settingsPage).toContain("'border-primary bg-transparent font-semibold text-primary shadow-none'");
  });

  test('旧插件入口选中工具页并打开内嵌插件', () => {
    const toolsPage = readFileSync(join(ADMIN_SRC, 'pages/Tools.tsx'), 'utf8');
    const pluginsRoute = readFileSync(join(ADMIN_SRC, 'routes/_authenticated/plugins.tsx'), 'utf8');
    expect(settingsPage).toContain("activeTab === 'plugins' ? 'tools' : activeTab");
    expect(settingsPage).toContain("initialTab={activeTab === 'plugins' ? 'plugins' : 'wp-sync'}");
    expect(settingsPage).not.toContain("id: 'plugins'");
    expect(toolsPage).toContain("activeTab === 'plugins'");
    expect(toolsPage).toContain('<Plugins />');
    expect(pluginsRoute).toContain("hash: 'plugins'");
  });

  test('设置页 tab 栏窄屏横向滚动，不换行', () => {
    // 九个 tab 换行会把下面的表单顶下去半屏
    expect(settingsPage).toContain('flex-nowrap');
    expect(settingsPage).toContain('overflow-x-auto');
  });
});

describe('后台首屏性能', () => {
  test('admin 是文件式路由应用，每条路由各自分包', async () => {
    expect(existsSync(join(ADMIN_SRC, 'App.tsx'))).toBe(false);
    expect(existsSync(join(ADMIN_SRC, 'routes/__root.tsx'))).toBe(true);
    const routes = new Bun.Glob('app/admin/src/routes/**/*.tsx');
    const routeFiles = await Array.fromAsync(routes.scan(REPO_ROOT));
    // 45+ 页面路由 + 外壳/布局 —— 证明是按路由分包，而不是一个大包
    expect(routeFiles.length).toBeGreaterThan(30);
  });

  test('首屏路径上没有远程字体样式表', () => {
    const css = readFileSync(join(ADMIN_SRC, 'styles/globals.css'), 'utf8');
    const root = readFileSync(join(ADMIN_SRC, 'routes/__root.tsx'), 'utf8');
    expect(css).not.toContain('static.bluecdn.com/fonts');
    // FontAwesome 必须客户端注入，绝不能作为阻塞渲染的 <link rel="stylesheet">
    expect(root).not.toMatch(/rel:\s*'stylesheet'/);
    expect(root).toContain("document.createElement('link')");
  });

  test('发布信息有缓存，也留着显式刷新的口子', () => {
    const service = readFileSync(join(REPO_ROOT, 'app/start/src/backend/routes/compat.ts'), 'utf8');
    const route = readFileSync(join(REPO_ROOT, 'app/start/src/routes/api/v1/admin/system/$action.ts'), 'utf8');
    expect(service).toContain('releaseListCacheTtlMs = 10 * 60 * 1000');
    expect(service).toContain('releaseListRequest');
    expect(route).toContain("searchParams.get('refresh') === '1'");
  });
});

describe('后台主题列表', () => {
  test('把 `_` 前缀的基线目录排除在外', () => {
    const src = readFileSync(join(REPO_ROOT, 'app/start/src/backend/routes/extensions.ts'), 'utf8');
    // 两个 list 函数都要过滤：内置目录与运行时上传目录都会枚举子目录
    const filters = src.match(/entry\.isDirectory\(\) && !entry\.name\.startsWith\('_'\)/g) || [];
    expect(filters.length).toBeGreaterThanOrEqual(2);
  });
});
