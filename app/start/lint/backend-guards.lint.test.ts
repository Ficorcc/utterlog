import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * 静态守卫：后端源码里的约定。
 *
 * 这些断言看的是「某个文件里有没有写某几行」「某段 SQL 长什么样」—— 多数
 * 行为已经由测试目录里的用例覆盖，这里留下的是「实现细节不许悄悄改回去」
 * 的那部分，属于 lint 而不是测试。跑法：bun run test:lint。
 */

const START_SRC = resolve(import.meta.dir, '..', 'src');
const REPO_ROOT = resolve(START_SRC, '..', '..', '..');

function sourceOf(relative: string) {
  return readFileSync(join(START_SRC, relative), 'utf8');
}

/** 取某个导出函数所在的源码片段（到下一个顶层 export 为止）。 */
function functionSource(source: string, name: string) {
  const start = source.indexOf(`export async function ${name}`);
  expect(start).toBeGreaterThan(-1);
  const rest = source.slice(start + 1);
  const next = rest.indexOf('\nexport ');
  return next === -1 ? rest : rest.slice(0, next);
}

describe('评论等级不能再写死', () => {
  /**
   * 前台每个人都显示 Lv.1、累计 1 条评论 —— 因为 listComments 里
   * `comment_count: 1` 和 `level: 1` 是写死的常量，从来没算过。
   * 线上实际有人评论 171 条、25 条、19 条，全都顶着 Lv.1。
   */
  const src = sourceOf('backend/public-read.ts');

  test('listComments 里没有 level: 1 / comment_count: 1 的常量', () => {
    expect(src).not.toMatch(/^\s+level:\s*1,\s*$/m);
    expect(src).not.toMatch(/^\s+comment_count:\s*1,\s*$/m);
  });

  test('等级由 levelForCount 算出来', () => {
    expect(src).toContain('level: levelForCount(');
  });

  test('累计数是一次性批量查的，不是每行一次查询', () => {
    // 用 = any($1) 一次查完整批，避免 N+1
    const fn = src.slice(src.indexOf('async function commentCountsByAuthor'), src.indexOf('export async function listPostComments'));
    expect(fn).toContain('= any($1)');
    expect(fn).toContain('group by');
    // 调用点在 map 之外
    const callAt = src.indexOf('await commentCountsByAuthor(rows)');
    const mapAt = src.indexOf('const data = rows.map(');
    expect(callAt).toBeGreaterThan(0);
    expect(callAt).toBeLessThan(mapAt);
  });

  test('登录用户按 user_id 归并，游客按邮箱', () => {
    const fn = src.slice(src.indexOf('async function commentCountsByAuthor'), src.indexOf('export async function listPostComments'));
    expect(fn).toContain('user_id');
    expect(fn).toContain('lower(author_email)');
  });

  test('只统计已通过的评论 —— 待审和垃圾评论不该抬高等级', () => {
    // 只框住 commentCountsByAuthor 这一个函数体（到它的收尾 return 为止），
    // 切到下一个 export 会把别处的同款查询也算进来
    const start = src.indexOf('async function commentCountsByAuthor');
    const fn = src.slice(start, src.indexOf('return { byEmail, byUser };', start));
    const approvedCount = (fn.match(/status = 'approved'/g) || []).length;
    expect(approvedCount).toBe(2); // 邮箱、user_id 两条查询各一次
  });
});

describe('博主的地理位置不对外露', () => {
  // 访客的归属地是社区氛围的一部分，但博主每条评论都标出常驻城市
  // 等于公开自己的行踪。在后端抹掉而不是只在前台隐藏 —— 否则 API 照样查得到。
  const src = sourceOf('backend/public-read.ts');

  test('listComments 对匿名请求隐藏博主 geo，后台保留', () => {
    expect(src).toContain('const hideGeo = isAdmin && !params.authed');
    expect(src).toContain('geo: hideGeo ? null : commentGeoFromRow(row.geo)');
  });

  test('listPostComments 这条路径同样隐藏 —— 不能换个接口就露出来', () => {
    const fn = src.slice(src.indexOf('export async function listPostComments'), src.indexOf('export async function listMoments'));
    expect(fn).toContain("row.user_role === 'admin' ? null : commentGeoFromRow");
    // 它原本没 join users，拿不到 role —— 必须 join 才判断得了
    expect(fn).toContain('u.role as user_role');
  });

  test('两条路径都还给非博主返回 geo', () => {
    // 判断的是 admin 分支返回 null，其余走正常解析
    expect(src).not.toMatch(/geo:\s*null,\s*$/m); // 不能无条件置空
    expect((src.match(/commentGeoFromRow\(row\.geo\)/g) || []).length).toBe(2);
  });
});

describe('AI 评论审核的接线', () => {
  const comments = sourceOf('backend/services/public-comments.ts');

  test('审核不再被全局审核开关短路', () => {
    const auditAt = comments.indexOf('auditCommentContent');
    const moderationAt = comments.indexOf("optionValue('comment_moderation'");
    expect(auditAt).toBeGreaterThan(0);
    expect(moderationAt).toBeGreaterThan(0);
    // 审核必须排在全局审核开关之前，否则默认配置下永远不执行
    expect(auditAt).toBeLessThan(moderationAt);
  });

  test('AI 判过不通过的评论，不会被后面的自动放行覆盖掉', () => {
    const autoApprove = comments.slice(comments.indexOf("optionValue('comment_moderation'"));
    expect(autoApprove).toContain('aiAudit');
  });

  test('审核跑过就留一条结论日志，与开没开 AI 回复无关', () => {
    expect(comments).toContain('logAuditDecision');
    // 必须在评论落库之后调用 —— 那时才知道最终状态
    expect(comments.indexOf('logAuditDecision(id')).toBeGreaterThan(comments.indexOf('rows[0]?.id'));
  });
});

describe('AI 的可观测性', () => {
  // 线上实测过：16 条 ai_logs 里有 12 条 user_id 为 null（评论审核、自动回复、
  // AI 陪读、语义搜索都写 null），而统计 SQL 带 `where user_id = $1`，
  // 于是后台「总调用次数 / 总 Token」看不到它们 —— 恰恰是唯一会失控烧钱的几类。
  test('AI 统计不按 user_id 过滤', () => {
    const src = sourceOf('backend/routes/ai.ts');
    const stats = src.slice(src.indexOf("if (action === 'stats')"), src.indexOf("if (action === 'stats')") + 1600);
    expect(stats).toContain('ai_logs');
    expect(stats).not.toMatch(/ai_logs\)\}\s+where user_id = \$1/);
    expect(stats).not.toMatch(/from \$\{table\('ai_logs'\)\} where user_id/);
  });

  test('评论侧的 logAi 会写 token 三列', () => {
    const src = sourceOf('backend/ai/comments.ts');
    const logAi = src.slice(src.indexOf('async function logAi'), src.indexOf('async function logAi') + 1200);
    for (const col of ['prompt_tokens', 'completion_tokens', 'total_tokens']) {
      expect(logAi).toContain(col);
    }
  });
});

describe('AI 队列的数据正确性', () => {
  const ai = sourceOf('backend/ai/comments.ts');

  test('限流数的是队列表，不是 ai_logs —— 日志在调用返回后才写，延迟窗口会全绕过', () => {
    const fn = ai.slice(ai.indexOf('async function replyRateLimitReached'), ai.indexOf('async function replyDelayMs'));
    expect(fn).toContain("table('ai_comment_queue')");
    expect(fn).not.toContain("table('ai_logs')");
  });

  test('入队 insert 带 on conflict，唯一索引兜底并发去重', () => {
    expect(ai).toContain('on conflict (comment_id) do nothing');
    // 撞上时 returning 为空，必须提前返回，不能拿 queueId=0 去白跑一次 AI
    const after = ai.slice(ai.indexOf('on conflict (comment_id) do nothing'));
    expect(after).toContain('if (!queueId) return;');
  });

  test('迁移里有唯一索引与外键（新装库走 schema.sql，没有外键，靠这里统一补）', () => {
    const src = sourceOf('backend/db/client.ts');
    expect(src).toContain('create unique index if not exists idx_ai_comment_queue_comment');
    expect(src).toContain('ai_comment_queue');
    expect(src).toMatch(/foreign key \(comment_id\) references \$\{table\('comments'\)\}\(id\) on delete cascade/);
  });

  test('启动流程注册了中断恢复', () => {
    expect(sourceOf('backend/index.ts')).toContain('startAiQueueRecovery()');
  });
});

describe('关键词拦截不再误杀', () => {
  const src = sourceOf('backend/services/public-comments.ts');

  test('英文按词边界：Essex / sexism / adulthood 不能被拦', () => {
    // 不再有裸的 'sex' / 'adult' / 'subscribe' 子串项
    const listArea = src.slice(src.indexOf('SPAM_WORDS_EN'), src.indexOf('async function isSpamComment'));
    expect(listArea).not.toContain("'sex'");
    expect(listArea).not.toContain("'adult'");
    expect(listArea).not.toContain("'subscribe'");
    // 英文走词边界正则
    expect(src).toContain('SPAM_EN_RE');
  });

  test('中文不再有单字「药」—— 中药 / 药店 这类正常内容曾被整个拦掉', () => {
    const listArea = src.slice(src.indexOf('SPAM_WORDS_ZH'), src.indexOf('SPAM_EN_RE'));
    expect(listArea).not.toContain("'药'");
    expect(listArea).toContain("'壮阳药'");
  });
});

describe('列表场景的取数列', () => {
  const src = sourceOf('backend/public-read.ts');

  test('列表模式不整行取；公开接口按白名单取，管理员仍整行取', () => {
    expect(src).toContain("params.fields === 'summary'");
    // 公开接口（匿名访客）走自己的白名单：没有正文、没有同步来源标识。
    expect(src).toContain('PUBLIC_POST_COLUMNS');
    expect(src).toContain('PUBLIC_EXCERPT_SOURCE');
    // 管理员仍然整行取 —— 后台要看得见同步来源与全部内部字段。
    expect(src).toContain("? 'p.*'");
  });

  test('embedding 不再进任何响应体', () => {
    expect(src).toContain('delete next.embedding;');
  });
});

describe('主题首屏预热', () => {
  const src = sourceOf('web/lib/theme.ts');

  test('不再兜底到默认主题', () => {
    // 原来的写法 `themeChunkFactories[active] || themeChunkFactories[DEFAULT_BLOG_THEME]`
    // 在站点跑 ShanYing 时，会把 Azure 的四个 chunk（实测 54,598 字节）白拉下来。
    expect(src).not.toContain('themeChunkFactories[DEFAULT_BLOG_THEME]');
  });

  test('两套内置主题都有首屏 chunk 表项', () => {
    // Layout 是 Suspense 边界的直接子节点：它没就位，hydration 期间整页白屏。
    expect(src).toMatch(/Azure:\s*\{\s*Layout:/);
    expect(src).toMatch(/ShanYing:\s*\{\s*Layout:/);
    expect(src).toMatch(/Azure:\s*\{[^}]*Header:/);
    expect(src).toMatch(/ShanYing:\s*\{[^}]*Header:/);
  });

  test('首页卡片只在首页预热', () => {
    expect(src).toContain("path === '/' || /^\\/page\\/\\d+$/.test(path)");
  });
});

describe('搜索结果与排行榜的取数', () => {
  const rankings = sourceOf('backend/services/comment-rankings.ts');
  const search = sourceOf('backend/services/search.ts');
  const searchPosts = functionSource(search, 'searchPosts');

  test('评论排行榜不再拼明文邮箱', () => {
    expect(rankings).not.toMatch(/'email:'\s*\|\|\s*lower\(/);
    expect(rankings).not.toMatch(/'email:'\s*\|\|\s*trim\(/);
    expect(rankings).not.toMatch(/'email:'\s*\|\|\s*coalesce\(/);
    expect(rankings).toContain('md5(lower(trim(coalesce(');
  });

  test('文章评论和说说评论用同一个哈希表达式', () => {
    const aliases = [...rankings.matchAll(/emailIdentityHashSql\('(\w+)'\)/g)].map((m) => m[1]);
    expect(aliases.length).toBeGreaterThanOrEqual(2);
    expect(aliases).toContain('c');
    expect(aliases).toContain('mc');
  });

  test('评论列表的访客统计用同一个表达式', () => {
    const publicRead = sourceOf('backend/public-read.ts');
    expect(publicRead).not.toMatch(/'email:'\s*\|\|\s*lower\(/);
    expect(publicRead).toContain('emailIdentityHashSql(alias)');
  });

  test('搜索不再 select *', () => {
    expect(searchPosts).not.toContain('select *');
  });

  test('内部同步来源列不进搜索结果', () => {
    expect(searchPosts).not.toContain('source_site_uuid');
    expect(searchPosts).not.toContain('source_type');
  });

  test('正文只给片段，不给整篇', () => {
    expect(searchPosts).toContain('content_snippet');
    // select 列表里也不能额外挂上裸的 content 列
    // （片段表达式里的 coalesce(content, '') 不算整列）。
    const selectLists = [...searchPosts.matchAll(/select\s+([\s\S]*?)\s+from\s/g)].map((m) => m[1]);
    expect(selectLists.length).toBeGreaterThanOrEqual(2);
    for (const list of selectLists) {
      expect(list).toContain('content_snippet');
      const cleaned = list.replace(/coalesce\(content, ''\)/g, '').replace(/content_snippet/g, '');
      expect(cleaned).not.toMatch(/(^|[\s,])content([\s,]|$)/);
    }
  });
});

describe('同步来源标识的路由接线', () => {
  test('四个分类标签接口都按登录角色决定要不要保留同步来源', () => {
    for (const file of [
      'routes/api/v1/categories.ts',
      'routes/api/v1/tags.ts',
      'routes/api/v1/categories/$id.ts',
      'routes/api/v1/tags/$id.ts',
    ]) {
      const source = sourceOf(file);
      expect(source).toContain('authenticateRequest');
      expect(source).toContain("session?.role === 'admin'");
    }
  });
});

describe('备份附件的判据', () => {
  test('不再按目的地决定要不要带附件', () => {
    const source = sourceOf('backend/routes/backup.ts');
    expect(source).not.toMatch(/includeUploads\s*:\s*destination/);
    expect(source).toContain('shouldIncludeUploads(config.uploadDir)');
  });
});

describe('访客 IP 的 SSR 透传', () => {
  test('保留 EdgeOne 的客户端 IP 转发', () => {
    const source = sourceOf('server/public-pages.ts');
    expect(source).toContain("'eo-client-ip': getRequestHeader('eo-client-ip')");
  });
});

describe('登出请求的凭据传递', () => {
  test('前台仍显式带 Bearer 令牌登出（localStorage 会话）', () => {
    const src = readFileSync(join(REPO_ROOT, 'app/start/src/web/lib/api.ts'), 'utf8');
    expect(src).toMatch(/logout:\s*\(accessToken\?:/);
    expect(src).toContain('Authorization: `Bearer ${accessToken}`');
    const store = readFileSync(join(REPO_ROOT, 'app/start/src/web/lib/store.ts'), 'utf8');
    expect(store).not.toMatch(/authApi\.logout\(\)/);
  });

  test('后台登出走 HttpOnly Cookie 会话（不再从 localStorage 取令牌）', () => {
    const src = readFileSync(join(REPO_ROOT, 'app/admin/src/lib/api.ts'), 'utf8');
    expect(src).toMatch(/logout:\s*\(_accessToken\?:/);
    expect(src).toContain('withCredentials: true');
    expect(src).not.toContain('Authorization: `Bearer ${accessToken}`');
    const store = readFileSync(join(REPO_ROOT, 'app/admin/src/lib/store.ts'), 'utf8');
    expect(store).toContain('authApi.logout()');
    expect(store).not.toContain('accessToken: access_token');
  });
});

describe('全新安装用的 schema.sql 不带清理语句', () => {
  /**
   * schema.sql 是「装到空库上」用的安装脚本。它一旦带上 pg_dump 的
   * 「先 DROP 再 CREATE」清理语句，安装路径就会要求超级用户：
   * 删掉 pgvector 之后，普通角色没权重建（pgvector 不是 trusted 扩展），
   * 应用角色降权这条路直接被堵死。
   *
   * 这份文件被重新生成过一次（把上游 v3.0.0 的纯 CREATE 版本换成了
   * 带清理语句的版本），当时没人发现：安装权限悄悄变高了，
   * 备份恢复测试也跟着一起失效。
   */
  const schema = readFileSync(join(REPO_ROOT, 'app/start/assets/schema.sql'), 'utf8');
  const cleanup = schema
    .split('\n')
    .map((line) => line.trim())
    .filter((line) =>
      /^DROP (INDEX|TABLE|SEQUENCE|EXTENSION|VIEW|MATERIALIZED VIEW|FUNCTION|TRIGGER|TYPE|AGGREGATE|CAST|DOMAIN|POLICY) /.test(line) ||
      /^ALTER TABLE (IF EXISTS )?ONLY .* DROP CONSTRAINT /.test(line) ||
      /^ALTER TABLE (IF EXISTS )?.* ALTER COLUMN .* DROP DEFAULT;$/.test(line) ||
      // 给扩展写注释也要是扩展的属主才能做 —— 应用角色不是属主，
      // 这条语句会让全新安装在最后一步失败。
      /^COMMENT ON EXTENSION /.test(line),
    );

  test('没有 DROP / DROP CONSTRAINT / DROP DEFAULT 这类清理语句', () => {
    expect(cleanup).toEqual([]);
  });

  test('表与索引照样建得出来', () => {
    expect(schema).toMatch(/^CREATE TABLE public\.ul_users/m);
    expect(schema).toMatch(/^CREATE TABLE public\.ul_posts/m);
    expect(schema).toMatch(/^CREATE INDEX idx_access_browser/m);
  });
});
