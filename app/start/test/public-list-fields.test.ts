import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  PUBLIC_EXCERPT_SOURCE,
  PUBLIC_POST_COLUMNS,
  SUMMARY_CATEGORY_FIELDS,
  SUMMARY_EXCERPT_SOURCE,
  SUMMARY_POST_COLUMNS,
  stripSiteOrigin,
  stripSiteOriginList,
} from '../src/backend/public-post-fields';

/**
 * 这一组用例锁住「首屏瘦身」三项改动的契约：
 *   1. 列表场景只查白名单里的列（归档页 SSR 注水载荷曾达 268KB）；
 *   2. 主题预热只预热**激活**主题的 chunk，不兜底到别的主题；
 *   3. 语法高亮只注册本站会用到的语言，不再拖进 refractor 的 38 种。
 */

const readSource = (relative: string) =>
  readFileSync(new URL(relative, import.meta.url), 'utf8');

const columns = SUMMARY_POST_COLUMNS.map((column) => column.replace(/^p\./, ''));

describe('列表场景的字段白名单', () => {
  test('包含前端每一处真实读取的字段', () => {
    for (const field of [
      'id', 'title', 'slug', 'display_id', 'type', 'status',
      'published_at', 'created_at', 'cover_url', 'excerpt', 'ai_summary',
      'comment_count', 'view_count', 'meta',
    ]) {
      expect(columns).toContain(field);
    }
  });

  test('不包含列表页根本不读的重量级字段', () => {
    // 这些字段之前跟着 `select p.*` 一路进到 SSR 注水载荷里：
    // embedding 是 1536 维向量，content 是整篇正文，其余是 SEO / 内部状态。
    for (const field of [
      'embedding', 'content', 'ai_questions', 'word_count', 'seo_title',
      'seo_description', 'seo_keywords', 'canonical_url', 'template',
      'allow_comment', 'pinned', 'deleted_at', 'updated_at', 'author_id',
      'password', 'html',
    ]) {
      expect(columns).not.toContain(field);
    }
  });

  test('不查生产库里根本不存在的列', () => {
    // password_protected：后台代码在读，但生产库的 ul_posts 里没有这一列 ——
    // 写进 SELECT 会让整条查询报错。
    expect(columns).not.toContain('password_protected');
  });

  test('摘要兜底只在 excerpt 与 ai_summary 都为空时才取正文片段', () => {
    expect(SUMMARY_EXCERPT_SOURCE).toContain("coalesce(p.excerpt, '') = ''");
    expect(SUMMARY_EXCERPT_SOURCE).toContain("coalesce(p.ai_summary, '') = ''");
    // 片段而不是整篇正文
    expect(SUMMARY_EXCERPT_SOURCE).toContain('left(p.content, 8000)');
  });

  test('列表只挂分类，且只带前端会读的几列', () => {
    expect(SUMMARY_CATEGORY_FIELDS.map((c) => c.replace(/^m\./, '')))
      .toEqual(['id', 'name', 'slug', 'icon', 'type']);
  });

  test('列表模式不整行取；公开接口按白名单取，管理员仍整行取', () => {
    const source = readSource('../src/backend/public-read.ts');
    expect(source).toContain("params.fields === 'summary'");
    // 公开接口（匿名访客）走自己的白名单：没有正文、没有同步来源标识。
    expect(source).toContain('PUBLIC_POST_COLUMNS');
    expect(source).toContain('PUBLIC_EXCERPT_SOURCE');
    // 管理员仍然整行取 —— 后台要看得见同步来源与全部内部字段。
    expect(source).toContain("? 'p.*'");
  });

  test('公开接口的白名单里没有同步来源标识，也没有正文', () => {
    const publicColumns = PUBLIC_POST_COLUMNS.map((c) => c.replace(/^p\./, ''));
    expect(publicColumns).toContain('id');
    expect(publicColumns).toContain('title');
    expect(publicColumns).toContain('slug');
    expect(publicColumns).toContain('cover_url');
    expect(publicColumns).toContain('excerpt');
    for (const field of ['content', 'embedding', 'source_site_uuid', 'source_type', 'source_id', 'author_id']) {
      expect(publicColumns).not.toContain(field);
    }
    // 摘要兜底仍然只取片段
    expect(PUBLIC_EXCERPT_SOURCE).toContain('left(p.content, 8000)');
  });

  test('同步来源标识的脱敏口径：匿名抹掉，管理员保留', () => {
    const row = { id: 1, source_site_uuid: 'abc', source_type: 'sync', source_id: 'x-1', title: 't' };
    expect(stripSiteOrigin(row)).toEqual({ id: 1, title: 't' });
    expect(stripSiteOrigin(row, true)).toBe(row);
    expect(stripSiteOriginList([row])[0].source_site_uuid).toBeUndefined();
    expect(stripSiteOriginList([row], true)[0].source_site_uuid).toBe('abc');
  });

  test('embedding 不再进任何响应体', () => {
    const source = readSource('../src/backend/public-read.ts');
    expect(source).toContain('delete next.embedding;');
  });
});

describe('主题首屏预热', () => {
  const source = readSource('../src/web/lib/theme.ts');

  test('不再兜底到默认主题', () => {
    // 原来的写法 `themeChunkFactories[active] || themeChunkFactories[DEFAULT_BLOG_THEME]`
    // 在站点跑 ShanYing 时，会把 Azure 的四个 chunk（实测 54,598 字节）白拉下来。
    expect(source).not.toContain('themeChunkFactories[DEFAULT_BLOG_THEME]');
  });

  test('两套内置主题都有首屏 chunk 表项', () => {
    // Layout 是 Suspense 边界的直接子节点：它没就位，hydration 期间整页白屏。
    expect(source).toMatch(/Azure:\s*\{\s*Layout:/);
    expect(source).toMatch(/ShanYing:\s*\{\s*Layout:/);
    expect(source).toMatch(/Azure:\s*\{[^}]*Header:/);
    expect(source).toMatch(/ShanYing:\s*\{[^}]*Header:/);
  });

  test('首页卡片只在首页预热', () => {
    expect(source).toContain("path === '/' || /^\\/page\\/\\d+$/.test(path)");
  });
});

describe('语法高亮的语言集', () => {
  test('只注册本站会用到的语言，不拖进 refractor 的全量语言', async () => {
    const { registeredPrismLanguages } = await import('../src/web/lib/prism');
    const languages = registeredPrismLanguages();
    // refractor 的 common 集合是 38 种语言（算上别名更多），产物实测把文章页
    // 那个 chunk 撑到 314KB。现在只留二十来个（含别名）。
    expect(languages.length).toBeLessThan(50);
    for (const language of ['bash', 'json', 'yaml', 'sql', 'python', 'typescript', 'jsx', 'tsx']) {
      expect(languages).toContain(language);
    }
  });

  test('core 的四种基础语言在册', async () => {
    const { registeredPrismLanguages } = await import('../src/web/lib/prism');
    const languages = registeredPrismLanguages();
    for (const language of ['markup', 'css', 'clike', 'javascript']) {
      expect(languages).toContain(language);
    }
  });
});
