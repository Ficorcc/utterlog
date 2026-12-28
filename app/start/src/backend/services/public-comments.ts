import { config, table } from '../config';
import { exec, many, nowUnix, one } from '../db/helpers';
import { optionValue } from '../db/options';
import { lookupGeoIpCached } from '../geoip';
import { sendConfiguredEmail } from '../email';
import { commentModerationUrl } from '../email/comment-moderation';
import { emailSite, newCommentEmail } from '../email/templates';
import { aiAuditFailAction, auditCommentContent, enqueueAiCommentReply, logAuditDecision } from '../ai/comments';
import { sendCommentModerationTelegram } from '../telegram';
import { sendCommentModerationWechat } from '../wechat';
import { notifyCommentReply } from './comments';
import { commentPagePath } from './guestbook';
import { createNotification } from './notifications';
import { PublicWriteError, issueCommentOwnerCookie } from './public-write';
import { sameVisitor } from './visitor-identity';
import { verifyCommentCaptcha } from './comment-captcha';

/**
 * 「老访客自动放行」：这个邮箱以前有已通过的评论，而且这次的来路对得上。
 *
 * 三条路都算「对得上」：
 *
 *   1. 邮箱 + 服务端看到的 IP 都一样（老规矩）；
 *   2. 邮箱一样 + 访客标识的签名一样 —— 还是那个浏览器来的就算老访客。
 *      换 IP 的场景很常见（移动网络换基站、宽带重拨、换个网络环境回来），
 *      只认 IP 的话这些老读者每次回来都要重新排进待审。
 *   3. 邮箱历史上有已通过的评论（默认 1 条，可用 comment_trust_approved_min 调整，
 *      设为 0 关闭）—— 「审核通过」这件事本身就沉淀为邮箱信任，不再要求
 *      IP 或浏览器能对上。后台「信任历史访客」的文案承诺的正是这一条：
 *      「评论者邮箱或浏览器指纹之前有过通过的评论，自动通过审核」。
 *      原来只实现了「邮箱 + 同 IP / 同浏览器」，读者换网络又换浏览器（或清了
 *      localStorage）就失效；而反垃圾关键词/频率检查在免审之前跑，不会被绕过。
 *
 * 第 2 条比的是**签名**不是访客标识明文：访客标识是客户端自报的随机串，
 * 直接拿来当证据不成立（谁报对了都能冒充），但拿它跟库里那条已通过评论的
 * 访客标识做签名比对是成立的 —— 等于「你还拿着当初那个浏览器里的钥匙」。
 * 明文比对在 SQL 里做不了（库里存的是明文），所以这条路是取回候选行、
 * 在服务端逐个比签名。
 *
 * 三条路都要求**邮箱同时对上**（统一忽略大小写，命中 idx_comments_author_email）：
 * 只知道访客标识、邮箱随便填是不够的。
 */
async function returningVisitorApproved(email: string, ip: string, visitorId: string) {
  if (!email) return false;
  const key = email.toLowerCase();
  if (ip) {
    const sameIp = await one<{ count: string }>(
      `select count(*)::text as count from ${table('comments')}
       where status = 'approved' and lower(author_email) = lower($1) and author_ip = $2`,
      [key, ip],
    ).catch(() => null);
    if (Number(sameIp?.count || 0) > 0) return true;
  }
  if (visitorId) {
    const rows = await many<{ visitor_id: string }>(
      `select distinct coalesce(visitor_id,'') as visitor_id from ${table('comments')}
       where status = 'approved' and lower(author_email) = lower($1) and coalesce(visitor_id,'') != ''`,
      [key],
    ).catch(() => []);
    if (rows.some((row) => sameVisitor(String(row.visitor_id || ''), visitorId))) return true;
  }
  const minApproved = Number.parseInt(String(await optionValue('comment_trust_approved_min', '1')), 10);
  if (Number.isFinite(minApproved) && minApproved > 0) {
    const approved = await one<{ count: string }>(
      `select count(*)::text as count from ${table('comments')}
       where status = 'approved' and lower(author_email) = lower($1)`,
      [key],
    ).catch(() => null);
    if (Number(approved?.count || 0) >= minApproved) return true;
  }
  return false;
}

export type PublicCommentRequest = {
  ip: string;
  userAgent: string;
  passportToken: string;
  userId: number;
};

type PassportIdentity = { email: string };

async function validPassportToken(token: string): Promise<PassportIdentity | null> {
  const value = token.trim();
  if (!value) return null;
  const res = await fetch('https://id.utterlog.com/api/v1/passport/verify', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: value }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => null);
  if (!res?.ok) return null;
  const payload = await res.json().catch(() => ({})) as Record<string, any>;
  const data = payload?.data || {};
  if (!payload?.success || !data.valid || !data.utterlog_id) return null;
  return { email: String(data.email || '').trim().toLowerCase() };
}

/**
 * 关键词拦截。命中即 spam 且短路掉后面的 AI 审核，所以词表宁窄勿宽 ——
 * 这里误杀的评论没有任何平反机会。
 *
 * 英文词必须按词边界匹配：原来是子串 includes，`sex` 命中 Essex/sexism、
 * `adult` 命中 adulthood；中文单字更糟，`药` 把中药、吃药、药店全杀了 ——
 * 一个聊健康话题的博客基本没法评论。中文改用明确的垃圾短语。
 */
const SPAM_WORDS_EN = [
  'casino', 'poker', 'viagra', 'cialis', 'lottery', 'free money', 'buy now', 'click here',
  'earn money', 'make money', 'xxx', 'porn',
];
const SPAM_WORDS_ZH = [
  '赌博', '博彩', '彩票', '代开发票', '刷单', '兼职日赚', '加微信', '加qq', '代孕',
  '壮阳药', '迷药', '办证', '发票代开',
];
const SPAM_EN_RE = new RegExp(`\\b(${SPAM_WORDS_EN.map((w) => w.replace(/ /g, '\\s+')).join('|')})\\b`, 'i');

/**
 * 评论黑名单。命中即 spam，短路 AI 审核、老访客免审与频率查询。
 *
 * 内置名单是已确认的 SEO 引流机器人：作者名塞关键词、正文伪装成正常感想，
 * 换 IP 和浏览器反复投稿。站长日后追加无需改代码发版 —— 在 `comment_blacklist`
 * 选项里每行写一条，支持 IP、邮箱、`@域名`、网站域名或作者名关键词。
 */
const BLOCKED_IPS = new Set(['180.165.52.240', '139.227.254.106']);
const BLOCKED_EMAILS = new Set(['kelala@htomail.com']);
const BLOCKED_AUTHOR_PATTERNS = ['biotage过柱机'];

/** 把网址或裸域名规范成主机名（去 www.）；IP、含 @ 或不像域名时返回空串。 */
function siteHostOf(value: string) {
  const raw = value.trim().toLowerCase();
  if (!raw || raw.includes('@') || /\s/.test(raw)) return '';
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  if (!hasScheme && raw.includes(':')) return '';
  try {
    const parsed = new URL(hasScheme ? raw : `http://${raw}`);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (!host.includes('.') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return '';
    return host;
  } catch {
    return '';
  }
}

async function isBlacklisted(authorName: string, email: string, ip: string, url = '') {
  const norm = (value: string) => value.trim().toLowerCase();
  const ipKey = norm(ip);
  const emailKey = norm(email);
  const authorKey = norm(authorName);
  if (BLOCKED_IPS.has(ipKey)) return true;
  if (BLOCKED_EMAILS.has(emailKey)) return true;
  if (BLOCKED_AUTHOR_PATTERNS.some((word) => authorKey.includes(word))) return true;
  const extra = String(await optionValue('comment_blacklist', ''))
    .split(/[\r\n,;]+/)
    .map(norm)
    .filter(Boolean);
  if (!extra.length) return false;
  const domain = emailKey.split('@')[1] || '';
  const siteHost = siteHostOf(url);
  return extra.some((entry) => {
    if (entry.startsWith('@')) return Boolean(domain) && entry.slice(1) === domain;
    if (entry.includes('@')) return entry === emailKey;
    if (entry === ipKey) return true;
    if (Boolean(authorKey) && authorKey.includes(entry)) return true;
    const host = siteHostOf(entry);
    return Boolean(siteHost && host) && (siteHost === host || siteHost.endsWith(`.${host}`));
  });
}

/**
 * 模板洗稿查重：SEO 引流机器人会把正文伪装成「正常读书感想」，
 * 靠 AI 审核时只看正文经常拿到 0.97 的「正常评论」结论；但它们换 IP、
 * 换邮箱、换网址批量投递时，正文往往是同一篇 AI 稿的改写，字符 4-gram
 * 重合度显著高于真人（线上实测两条 Leo/Alex Wang 模板为 0.16，
 * 同期 85 条正常评论两两最高仅 0.099）。
 *
 * 只比对 60 字以上的长评论并要求足够多的重合片段，避免「祝身体健康」
 * 这类短祝福被误杀。
 */
function contentGrams(text: string, size = 4) {
  const compact = text.toLowerCase().replace(/\s+/g, '');
  const grams = new Set<string>();
  for (let i = 0; i + size <= compact.length; i++) grams.add(compact.slice(i, i + size));
  return grams;
}

async function isTemplateSpam(content: string) {
  if ([...content].length < 60) return false;
  const current = contentGrams(content);
  if (current.size < 20) return false;
  const rows = await many<{ content: string }>(
    `select content from ${table('comments')}
     where created_at > $1 and length(content) >= 180
     order by id desc limit 500`,
    [nowUnix() - 90 * 86400],
  ).catch(() => []);
  return rows.some((row) => {
    const other = contentGrams(String(row.content || ''));
    if (other.size < 20) return false;
    let shared = 0;
    for (const gram of current) if (other.has(gram)) shared++;
    if (shared < 12) return false;
    return shared / (current.size + other.size - shared) >= 0.14;
  });
}

async function isSpamComment(content: string, authorName: string, email: string, ip: string, url = '') {
  if (await isBlacklisted(authorName, email, ip, url)) return true;
  if (await isTemplateSpam(content)) return true;
  const lower = content.toLowerCase();
  if ((lower.match(/https?:\/\//g) || []).length > 2) return true;
  if (SPAM_EN_RE.test(content)) return true;
  if (SPAM_WORDS_ZH.some((word) => lower.includes(word))) return true;
  const emailLower = email.toLowerCase();
  if (['tempmail.', 'guerrillamail.', 'throwaway.', 'yopmail.', 'sharklasers.'].some((domain) => emailLower.includes(domain))) return true;
  if (/(.)\1{9,}/u.test(content)) return true;
  const recent = await one<{ count: string }>(
    `select count(*)::text as count from ${table('comments')} where author_ip = $1 and created_at > $2`,
    [ip, nowUnix() - 600],
  ).catch(() => null);
  return Number(recent?.count || 0) >= 5;
}

async function resolveCommentGeo(ip: string) {
  try {
    const provider = await optionValue('ip_geo_provider', 'ipx');
    // 走缓存版：同一个 IP 反复提交评论时不必每次都打一次第三方。
    const geo = await lookupGeoIpCached(ip, provider, 2500);
    if (!geo?.country_code) return null;
    return {
      country_code: geo.country_code.toLowerCase(),
      country: geo.country,
      province: geo.province,
      city: geo.city,
    };
  } catch {
    return null;
  }
}

export async function createPublicComment(input: unknown, request: PublicCommentRequest) {
  const body = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const content = String(body.content || '').trim();
  if ([...content].length < 5) throw new PublicWriteError(400, 'BAD_REQUEST', '评论内容至少 5 个字');
  if ([...content].length > 20_000) throw new PublicWriteError(400, 'BAD_REQUEST', '评论内容不能超过 20000 字');
  if ((await optionValue('allow_comments', 'true')) === 'false') throw new PublicWriteError(400, 'BAD_REQUEST', '站点已关闭评论');

  const authorEmail = String(body.author_email || body.email || '').trim();
  const authorName = String(body.author_name || body.author || body.name || '');
  // 客户端自报的访客标识：浏览器 localStorage 里的 UUID。
  //
  // 它**不是**身份凭证（谁报对了都能冒充），所以编辑权限另有服务端签发的
  // Cookie。这里用它只是两件事：一是「私密评论只有作者本人看得到正文」这类
  // 同浏览器识别；二是老访客免审的签名比对（见 returningVisitorApproved）——
  // 比的是签名，不是明文。
  const visitorId = String(body.visitor_id || '');
  const authorUrl = String(body.author_url || body.url || '').trim();
  if ((await optionValue('comment_require_email', 'true')) !== 'false' && !authorEmail) {
    throw new PublicWriteError(400, 'BAD_REQUEST', '请填写邮箱');
  }
  const postId = Number.parseInt(String(body.post_id || body.postId || ''), 10) || 0;
  const post = await one<{
    id: number; title: string; slug: string | null; type: string; allow_comment: boolean | null;
    display_id: number | null; published_at: string | null; created_at: number | null; category_slug: string;
  }>(
    `select p.id, p.title, p.slug, p.type, p.allow_comment, p.display_id, p.published_at, p.created_at,
            coalesce((select m.slug from ${table('relationships')} r join ${table('metas')} m on m.id = r.meta_id
     where r.post_id = p.id and m.type = 'category' order by m.id asc limit 1), '') as category_slug
     from ${table('posts')} p where p.id = $1 and p.status = 'publish' limit 1`,
    [postId],
  );
  if (!post) throw new PublicWriteError(404, 'NOT_FOUND', '文章');
  if (post.type === 'guestbook' && (await optionValue('page_guestbook', 'true')) === 'false') {
    throw new PublicWriteError(404, 'NOT_FOUND', '留言板');
  }
  if (post.allow_comment === false) throw new PublicWriteError(400, 'BAD_REQUEST', '该文章已关闭评论');

  const parentId = Number.parseInt(String(body.parent_id || body.parentId || ''), 10) || 0;
  if (parentId > 0) {
    const parent = await one<{ post_id: number }>(
      `select post_id from ${table('comments')} where id = $1 and status = 'approved' limit 1`, [parentId],
    );
    if (!parent || Number(parent.post_id) !== postId) {
      throw new PublicWriteError(400, 'BAD_REQUEST', '回复的评论不存在或未通过审核');
    }
  }

  const role = request.userId > 0
    ? await one<{ role: string }>(`select role from ${table('users')} where id = $1`, [request.userId]).catch(() => null)
    : null;
  let status = role?.role === 'admin' ? 'approved' : 'pending';
  const requireModeration = (await optionValue('comment_moderation', 'false')) === 'true';
  // 严格人工审核：开启 comment_moderation 时，所有「新访客」公开投稿一律进 pending，
  // 不再因 AI 判通过或 Utterlog Passport 自动放行；老访客邮箱信任照旧免审。
  // 验证码与反垃圾（黑名单、模板查重、关键词、频率）照旧先跑，命中仍直接 spam。
  const strictModeration = requireModeration && (await optionValue('comment_moderation_strict', 'false')) === 'true';
  const hasExternalLink = Boolean(authorUrl) || /https?:\/\//i.test(content);
  // 所有公开投稿（含持 Utterlog Passport 的访问者）一律先过验证码与反垃圾：
  // 黑名单、90 天模板查重、关键词、频率。原先 passport 直接 approved 且排在最前，
  // 等于拿一个 id.utterlog.com 的公开通行证就能跳过全部拦截和人工审核。
  if (status === 'pending' && !(await verifyCommentCaptcha(body))) {
    throw new PublicWriteError(400, 'CAPTCHA_INVALID', '验证码错误或已过期');
  }
  if (status === 'pending' && await isSpamComment(content, authorName, authorEmail, request.ip, authorUrl)) status = 'spam';
  const trustReturning = (await optionValue('comment_trust_returning', 'true')) !== 'false';
  // 通行密钥与老访客邮箱信任同级：都要先过反垃圾，且受同一开关控制。
  // ① 通行证邮箱必须与投稿邮箱一致，防止拿 A 的通行证给 B 免审；
  // ② 开了人工审核时，带外链的新身份仍需人工确认，防止用公开通行证批量发推广链接；
  // ③ 严格人工审核开启时完全跳过 passport 免审（通行证只证明身份、不代表老访客），
  //    也不必再请求外部身份服务；老访客仍由下面的 returningVisitorApproved() 放行。
  const passport = status === 'pending' && !strictModeration ? await validPassportToken(request.passportToken) : null;
  const passportEmailMatches = Boolean(passport && (!passport.email || passport.email === authorEmail.toLowerCase()));
  if (status === 'pending' && trustReturning && passportEmailMatches && (!requireModeration || !hasExternalLink)) {
    status = 'approved';
  }
  if (status === 'pending' && trustReturning) {
    if (await returningVisitorApproved(authorEmail, request.ip, visitorId)) status = 'approved';
  }

  // AI 审核要排在「全局审核开关」之前。
  //
  // 之前它在后面，而 comment_moderation 默认 false 会先把 status 改成 approved，
  // 于是审核那行的 `status === 'pending'` 永远不成立 —— 站长把「启用 AI 审核」
  // 打开、配好 provider、测试通过，线上一条都没审，后台还没有任何提示。
  //
  // 现在只要开了 ai_comment_audit_enabled 就跑，与「评论需要人工审核」解耦：
  // 判不通过按 failAction 处理；判通过则视为已审核，即使开了人工审核也自动上墙
  // （否则新访客的评论仍需逐条人工点通过，AI 审核等于白开）；判不了
  // （auditCommentContent 返回 null）就当没审过，交回人工审核开关决定。
  const aiAudit = status === 'pending' && request.userId === 0
    ? await auditCommentContent(content, {
        authorName, authorEmail, authorUrl, postTitle: post.title,
      }).catch((err) => {
        console.warn('[ai-audit] 审核调用失败，按未审核处理:', err instanceof Error ? err.message : err);
        return null;
      })
    : null;
  const auditRan = status === 'pending' && request.userId === 0;
  let aiRejected = false;
  if (aiAudit && !aiAudit.passed) {
    const failAction = await aiAuditFailAction();
    // reject 落 spam，pending 留待人工，ignore 不动 —— 无论哪种都跳过下面的
    // 自动放行，否则刚判定的结果会被立刻覆盖掉
    if (failAction === 'reject') status = 'spam';
    else if (failAction === 'pending') aiRejected = true;
  }

  if (status === 'pending' && !aiRejected) {
    // AI 明确判通过（或没开 AI 审核）时按全局审核开关决定；
    // AI 判不通过且 failAction=pending 的留待人工看。
    //
    // 但「AI 判通过」不能无条件架空人工审核开关：SEO 引流机器人必经「填网址」
    // 这一步，正文又专门伪装成正常感想，模型只看正文极易给出 0.97 的通过结论。
    // 开了 comment_moderation 时，带外链的新访客即使 AI 判通过也先留待人工；
    // 老访客邮箱信任此前已直接 approved，正常读者无外链评论也不受影响。
    if (!requireModeration || (!strictModeration && aiAudit?.passed && !hasExternalLink)) status = 'approved';
  }
  const geo = await resolveCommentGeo(request.ip);
  const now = nowUnix();
  // 私密评论：只有站长和作者本人看得到正文（列表接口按访客身份遮罩）。
  const isPrivate = body.private === true || body.private === 1 || body.private === '1'
    || body.is_private === true || body.is_private === 1 || body.is_private === '1';
  const rows = await many<{ id: number }>(
    `insert into ${table('comments')}
      (post_id, parent_id, author_name, author_email, author_url, content, status, author_ip,
       author_agent, user_id, visitor_id, client_hints, geo, created_at, updated_at, is_private)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$14,$15) returning id`,
    [
      postId, parentId > 0 ? parentId : 0, body.author_name || body.author || body.name || '', authorEmail,
      authorUrl, content, status, request.ip, request.userAgent, request.userId,
      visitorId, String(body.client_hints || ''), geo ? JSON.stringify(geo) : null, now,
      isPrivate,
    ],
  );
  const id = Number(rows[0]?.id || 0);
  // 匿名访客的编辑凭证在**发表评论的时候就签发**。
  //
  // 编辑凭证是服务端签的 HttpOnly Cookie（绑评论 + 访客标识的哈希）。
  // 以前第一次编辑只能靠请求体里自报的 visitor_id —— 那等于「谁报对了
  // visitor_id 谁就能改这条评论」。凭证改在创建时下发，作者本人照常能在
  // 编辑窗口内改错字，但别人拿不到。
  const ownerCookie = visitorId ? issueCommentOwnerCookie(id, visitorId) : '';
  // 审核跑过就记一条结论，不管判定如何、也不管开没开 AI 回复。
  // 这是「为什么这条评论被拦了」唯一能事后追溯的地方。
  if (auditRan) void logAuditDecision(id, aiAudit, status).catch(() => {});
  if (status === 'approved') {
    await exec(`update ${table('posts')} set comment_count = comment_count + 1 where id = $1`, [postId]).catch(() => {});
  }
  if (request.userId === 0 || status === 'pending') {
    await createNotification({
      type: 'comment',
      title: `${String(body.author_name || body.author || body.name || '访客')} 发表了新评论`,
      content: `状态: ${status} | ${content.slice(0, 100)}`,
      createdAt: now,
    }).catch(() => {});
  }
  if (status === 'pending') {
    void sendCommentModerationTelegram({
      commentId: id,
      postTitle: post.title,
      author: String(body.author_name || body.author || body.name || '访客'),
      email: authorEmail,
      url: authorUrl,
      ip: request.ip,
      content,
    });
    void sendCommentModerationWechat({
      commentId: id,
      postTitle: post.title,
      author: String(body.author_name || body.author || body.name || '访客'),
      email: authorEmail,
      url: authorUrl,
      ip: request.ip,
      content,
    });
  }

  // 回复通知。此前只有后台的「回复」按钮会发，前台评论框这条路径完全没有
  // —— 无论访客之间还是博主在文章页下回复，被回复的人都收不到任何提醒，
  // 评论区根本对话不起来。
  //
  // 只在评论已通过时发：待审核的还没公开，提前通知等于把没过审的内容漏出去。
  if (parentId > 0 && status === 'approved') {
    void notifyPublicCommentReply({
      parentId,
      replyId: id,
      replierName: String(body.author_name || body.author || body.name || '访客'),
      replierEmail: authorEmail,
      content,
      now,
    });
  }
  if ((await optionValue('comment_notify_admin', 'true')) !== 'false' && request.userId === 0) {
    const admin = await one<{ email: string }>(
      `select email from ${table('users')} where role = 'admin' order by id asc limit 1`,
    ).catch(() => null);
    const siteUrl = (await optionValue('site_url', config.appUrl)).replace(/\/+$/, '');
    if (admin?.email) {
      const site = await emailSite();
      // 一键审核链接：点开是确认页，确认后才生效（防邮件网关预取时误操作）
      const [approveUrl, spamUrl] = await Promise.all([
        commentModerationUrl(siteUrl, id, 'approve').catch(() => ''),
        commentModerationUrl(siteUrl, id, 'spam').catch(() => ''),
      ]);
      await sendConfiguredEmail(
        admin.email,
        `新评论 - ${post.title}`,
        newCommentEmail(site, {
          author: String(body.author_name || body.author || body.name || '访客'),
          postTitle: post.title,
          content: content.slice(0, 500),
          status,
          email: String(body.author_email || body.email || ''),
          url: String(body.author_url || body.url || ''),
          ip: request.ip || '',
          ipLocation: [geo?.city, geo?.province, geo?.country].filter(Boolean).join(' · '),
          countryCode: geo?.country_code || '',
          postedAt: now,
          approveUrl,
          spamUrl,
          postUrl: `${siteUrl}${await commentPagePath(post, postId, id)}`,
          manageUrl: `${siteUrl}/admin/comments`,
        }),
      ).catch(() => {});
    }
  }
  if (status === 'approved' && request.userId === 0) {
    void enqueueAiCommentReply({ commentId: id, postId, parentId: parentId > 0 ? parentId : 0, content, audit: aiAudit }).catch(() => {});
  }
  return { id, status, ownerCookie };
}

/**
 * 给被回复的人发通知。
 *
 * 单独拿出来是因为要先把父评论查全（作者名、邮箱、原文、时间，以及作者是不是
 * 博主），而插入评论那段只留了一个 parentId。fire-and-forget：通知发不出去
 * 不该拖慢发表评论的响应，失败原因由 notifyCommentReply 记进服务日志。
 */
async function notifyPublicCommentReply(args: {
  parentId: number;
  replyId: number;
  replierName: string;
  replierEmail: string;
  content: string;
  now: number;
}) {
  const parent = await one<{
    post_id: number; author_name: string; author_email: string | null;
    content: string; role: string | null; created_at: number;
  }>(
    `select c.post_id, c.author_name, c.author_email, c.content, c.created_at, coalesce(u.role,'') as role
     from ${table('comments')} c left join ${table('users')} u on u.id = c.user_id
     where c.id = $1`,
    [args.parentId],
  ).catch(() => null);
  if (!parent) return;
  await notifyCommentReply({
    parent,
    replier: { name: args.replierName, email: args.replierEmail },
    replyId: args.replyId,
    content: args.content,
    now: args.now,
  });
}
