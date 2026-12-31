/**
 * 微信入站命令处理。
 *
 * 网关把收到的微信消息规范化后 POST 到 /api/v1/wechat/inbound，
 * 这里负责解析指令、调用站点服务、再把结果发回微信。
 *
 * 能力：
 *   /publish              分步发布文章（标题 → 正文 → 确认）
 *   /moment [内容]        发布说说（分步图文流程，支持最多 9 张图）
 *   POST /api/v1/wechat/moment  对外发布带图说说接口（网关密钥鉴权）
 *   /reply <评论ID> <内容>  回复评论
 *   /comments             待审核评论列表
 *   /approve /reject <ID> 审核评论
 *   /refresh              刷新 RSS 订阅源
 *   /stats                数据报告
 *   /ai <问题>            AI 问答
 *   直接发图              上传到媒体库（发布流程中则作为封面）
 *
 * 分步会话状态存在 options 表里（wechat_sessions），30 分钟过期。
 *
 * 依赖全部走 createWechatBot(deps) 注入：单测传假实现就能跑完整条命令链，
 * 不用去 mock 全局模块（mock.module 是全局的，会污染同批次的其它测试）。
 */

import { extname } from 'node:path';
import { config, table } from '../config';
import { exec, intParam, many, nowUnix, one } from '../db/helpers';
import { optionValue, saveOption } from '../db/options';
import { storeUploadedBytes } from '../media/storage';
import { replyToAdminComment } from '../services/comments';
import { createPost, postPath } from '../services/posts';
import { buildDailyReport, sendWechatImage, sendWechatText, wechatGatewayRequest } from '../wechat';
import { callAiText } from './ai';
import { runFeedFetch } from './compat';

/** 网关规范化后的入站消息。 */
export type WechatInboundMessage = {
  id?: string;
  /** 发送者微信 ID（wxid_xxx） */
  from: string;
  fromName?: string;
  /** 群 ID，私聊为空 */
  roomId?: string;
  roomName?: string;
  text?: string;
  type?: 'text' | 'image' | 'file' | 'other';
  /** 图片原始地址（网关可下载的地址） */
  imageUrl?: string;
  filename?: string;
  /** 被引用消息的正文（用于「引用回复 = 回复评论」） */
  replyTo?: string;
  timestamp?: number;
};

export class WechatServiceError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

/** 站点侧依赖：真实实现与测试假实现走同一套接口。 */
export type WechatBotDeps = {
  optionValue: (name: string, fallback?: string) => Promise<string>;
  saveOption: (name: string, value: string) => Promise<void>;
  one: <T extends Record<string, unknown> = any>(query: string, params?: unknown[]) => Promise<T | null>;
  many: <T extends Record<string, unknown> = any>(query: string, params?: unknown[]) => Promise<T[]>;
  exec: (query: string, params?: unknown[]) => Promise<unknown>;
  nowUnix: () => number;
  intParam: (value: string | undefined, fallback?: number) => number;
  createPost: (body: Record<string, unknown>, userId: number) => Promise<number>;
  replyToAdminComment: (parentId: number, userId: number, input: unknown) => Promise<any>;
  storeUploadedBytes: (
    bytes: Buffer, ext: string, mimeType: string, folder: string,
  ) => Promise<{ relativePath: string; url: string; driver: string }>;
  runFeedFetch: (options: Record<string, unknown>) => Promise<any>;
  callAiText: (
    messages: { role: string; content: string }[], action: string, userId?: number,
  ) => Promise<{ content: string }>;
  buildDailyReport: () => Promise<{ date: string; lines: string[] }>;
  sendText: (to: string, text: string) => Promise<boolean>;
  sendImage: (to: string, url: string, caption?: string) => Promise<boolean>;
  /** 严格发送：失败时抛出网关/iLink 的原始错误，供后台「测试连接」展示真实原因。 */
  sendTextStrict?: (to: string, text: string) => Promise<void>;
  sendImageStrict?: (to: string, url: string, caption?: string) => Promise<void>;
  postPath: (post: Record<string, unknown>, template: string, timeZone: string) => string;
};

const realDeps: WechatBotDeps = {
  optionValue,
  saveOption,
  one: one as WechatBotDeps['one'],
  many: many as WechatBotDeps['many'],
  exec,
  nowUnix,
  intParam,
  createPost,
  replyToAdminComment,
  storeUploadedBytes,
  runFeedFetch: runFeedFetch as WechatBotDeps['runFeedFetch'],
  callAiText: callAiText as WechatBotDeps['callAiText'],
  buildDailyReport,
  sendText: (to, text) => sendWechatText(to, text),
  sendImage: (to, url, caption) => sendWechatImage(to, url, caption),
  sendTextStrict: async (to, text) => { await wechatGatewayRequest('/send/text', { to, text }); },
  sendImageStrict: async (to, url, caption) => { await wechatGatewayRequest('/send/image', { to, url, caption: caption || '' }); },
  postPath,
};

// ---------------------------------------------------------------------------
// 会话状态（分步发布）
// ---------------------------------------------------------------------------

type WechatSession = {
  stage: 'title' | 'body' | 'confirm' | 'moment';
  title?: string;
  content?: string;
  cover?: string;
  /** 说说会话中已上传到媒体库的图片地址（最多 9 张） */
  images?: string[];
  /** 由 setSession 统一写入，调用方不用关心 */
  updatedAt?: number;
};

const SESSION_TTL = 30 * 60 * 1000;

/**
 * 出站失败时给后台看的提示。
 *
 * iLink 报 `prepare failed` 不是网关地址或网络问题，而是会话的 context_token 过期
 * （用户超过约 24 小时没在微信里给机器人发消息）。照原话报「网关地址与网络」会把人
 * 引到错误方向，这里翻译成能照着做的提示并保留原始原因。
 */
function wechatSendFailureMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error || '');
  if (/prepare failed/i.test(raw)) {
    return `微信会话上下文已过期：请在微信里给机器人发任意一条消息，再回来重试（${raw}）`;
  }
  return raw ? `网关未返回成功，请检查网关地址与网络（${raw}）` : '网关未返回成功，请检查网关地址与网络';
}

export function createWechatBot(deps: WechatBotDeps) {
  // -------------------------------------------------------------------------
  // 会话状态
  // -------------------------------------------------------------------------

  async function loadSessions(): Promise<Record<string, WechatSession>> {
    const raw = (await deps.optionValue('wechat_sessions', '{}')).trim();
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed as Record<string, WechatSession> : {};
    } catch {
      return {};
    }
  }

  async function saveSessions(sessions: Record<string, WechatSession>) {
    await deps.saveOption('wechat_sessions', JSON.stringify(sessions));
  }

  function sessionKey(message: WechatInboundMessage) {
    const from = String(message.from || '').trim();
    const room = String(message.roomId || '').trim();
    return room ? `${room}:${from}` : from;
  }

  /** 取当前用户的会话；过期的一律当没有。 */
  async function getSession(key: string): Promise<WechatSession | null> {
    const sessions = await loadSessions();
    const session = sessions[key];
    if (!session) return null;
    if (Date.now() - Number(session.updatedAt || 0) > SESSION_TTL) {
      delete sessions[key];
      await saveSessions(sessions);
      return null;
    }
    return session;
  }

  async function setSession(key: string, session: WechatSession | null) {
    const sessions = await loadSessions();
    if (!session) delete sessions[key];
    else sessions[key] = { ...session, updatedAt: Date.now() };
    await saveSessions(sessions);
  }

  // -------------------------------------------------------------------------
  // 基础工具
  // -------------------------------------------------------------------------

  /** 回复目标：群里回群，私聊回人。 */
  function replyTarget(message: WechatInboundMessage) {
    return String(message.roomId || message.from || '').trim();
  }

  async function allowedTargets(): Promise<string[]> {
    const raw = (await deps.optionValue('wechat_allowed_users', '')).trim();
    if (!raw) return [];
    return raw.split(/[\s,，;；]+/).map((item) => item.trim()).filter(Boolean);
  }

  async function adminUserId(): Promise<number> {
    const admin = await deps.one<{ id: number }>(
      `select id from ${table('users')} where role = 'admin' order by id asc limit 1`,
    ).catch(() => null);
    return Number(admin?.id || 1);
  }

  /** 文章公开链接。跟发布通知用的是同一套 permalink 规则。 */
  async function postPublicUrl(postId: number): Promise<string> {
    const post = await deps.one<Record<string, unknown>>(
      `select p.*, coalesce((select m.slug from ${table('relationships')} r join ${table('metas')} m on m.id = r.meta_id
        where r.post_id = p.id and m.type = 'category' order by m.id asc limit 1), '') as category_slug
       from ${table('posts')} p where p.id = $1`, [postId],
    ).catch(() => null);
    if (!post) return '';
    const permalink = (await deps.optionValue('permalink_structure', '/posts/%postname%')).trim() || '/posts/%postname%';
    const timeZone = (await deps.optionValue('site_timezone', 'Asia/Shanghai')).trim() || 'Asia/Shanghai';
    const origin = String(await deps.optionValue('site_url', config.appUrl)).replace(/\/+$/, '');
    const path = deps.postPath(post, permalink, timeZone);
    return origin ? `${origin}${path}` : path;
  }

  /**
   * 中文说法 → 内部斜杠命令。
   *
   * 微信里打字全中文更顺手，所以把「统计」「回复 12 内容」「写完了」这类说法
   * 翻译成内部的 /stats、/reply、/publish_done；原来的斜杠写法继续可用。
   */
  const CHINESE_COMMANDS: Record<string, string> = {
    '帮助': '/help', '怎么用': '/help', '使用说明': '/help', '命令': '/help', '？': '/help', '?': '/help',
    '发布': '/publish', '写文章': '/publish', '新文章': '/publish', '写一篇': '/publish', '发文章': '/publish',
    '发说说': '/moment', '说说': '/moment', '发条说说': '/moment', '写说说': '/moment',
    '写完了': '/publish_done', '写好了': '/publish_done', '写完': '/publish_done', '正文写完': '/publish_done',
    '完成': '/publish_done', '好了': '/publish_done', '结束': '/publish_done',
    '确认发布': '/publish_confirm', '确认': '/publish_confirm', '发布吧': '/publish_confirm', '发吧': '/publish_confirm',
    '取消': '/publish_cancel', '算了': '/publish_cancel', '不发了': '/publish_cancel', '放弃': '/publish_cancel',
    '评论': '/comments', '待审': '/comments', '待审核': '/comments', '待审评论': '/comments',
    '通过': '/approve', '驳回': '/reject', '拒绝': '/reject', '退回': '/reject', '不通过': '/reject',
    '回复': '/reply',
    '统计': '/stats', '数据': '/stats', '报告': '/stats', '日报': '/stats',
    '刷新': '/refresh', '更新订阅': '/refresh', '刷新订阅': '/refresh', '更新': '/refresh',
    '问': '/ai', '问ai': '/ai', '问问': '/ai',
  };

  /** 老写法的别名，保持兼容。 */
  const SLASH_ALIASES: Record<string, string> = {
    '/moments': '/moment',
    '/cancel': '/publish_cancel',
    '/report': '/stats',
    '/feed': '/refresh',
    '/pending': '/comments',
  };

  /**
   * 把一条消息解析成「内部命令 + 参数」。
   *
   * 只认完整的第一段（按空格切）匹配命令，所以普通中文句子不会误判成命令；
   * 参数部分原样保留（评论 ID、回复内容、AI 问题）。
   */
  function parseCommand(text: string): { cmd: string; rest: string } {
    const raw = String(text || '').trim();
    const head = raw.split(/\s+/)[0] ?? '';
    const rest = raw.slice(head.length).trim();
    const key = head.replace(/^[/／]/, '').replace(/[，,。.！!？?：:；;]+$/, '').toLowerCase();
    const chinese = CHINESE_COMMANDS[key];
    if (chinese) return { cmd: chinese, rest };
    if (head.startsWith('/') || head.startsWith('／')) {
      const cmd = head.toLowerCase();
      return { cmd: SLASH_ALIASES[cmd] || cmd, rest };
    }
    return { cmd: '', rest };
  }

  function helpText() {
    return [
      'Utterlog 微信助手',
      '',
      '发布              开始写文章（标题 → 正文 → 确认）',
      '发说说 [内容]      发布说说；单独发「发说说」可图文分步发布（最多 9 张图）',
      '写完了            正文写完，进入确认',
      '确认发布          确认发布这篇文章',
      '取消              取消本次发布',
      '评论              待审核评论列表',
      '通过 <ID>         通过评论',
      '驳回 <ID>         拒绝评论',
      '回复 <ID> <内容>  回复评论',
      '统计              数据报告',
      '刷新              刷新 RSS 订阅源',
      '问 <问题>         AI 问答',
      '帮助              这份说明',
      '',
      '直接发图片 → 上传到媒体库（发布流程中则作为封面）',
      '其他文字 → 当说说发出去',
      '（/publish、/reply、/stats 这些斜杠写法也照样能用）',
    ].join('\n');
  }

  // -------------------------------------------------------------------------
  // 图片处理
  // -------------------------------------------------------------------------

  async function downloadImage(url: string): Promise<{ bytes: Buffer; ext: string; mimeType: string }> {
    const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`下载图片失败: HTTP ${res.status}`);
    const type = res.headers.get('content-type') || '';
    const bytes = Buffer.from(await res.arrayBuffer());
    let ext = (type.split('/')[1] || '').split(';')[0].trim().toLowerCase();
    if (!ext || ext === 'octet-stream') {
      ext = extname(new URL(url).pathname).replace('.', '').toLowerCase() || 'jpg';
    }
    if (ext === 'jpeg') ext = 'jpg';
    if (!['jpg', 'png', 'gif', 'webp', 'avif', 'svg'].includes(ext)) ext = 'jpg';
    return { bytes, ext, mimeType: type || `image/${ext}` };
  }

  /** 图片进媒体库。返回可访问的 URL。 */
  async function saveImageToLibrary(url: string, folder = 'covers') {
    const { bytes, ext, mimeType } = await downloadImage(url);
    const stored = await deps.storeUploadedBytes(bytes, ext, mimeType, folder);
    const ts = deps.nowUnix();
    await deps.exec(
      `insert into ${table('media')} (name, filename, url, mime_type, size, driver, category, created_at)
       values ($1,$2,$3,$4,$5,$6,'image',$7)`,
      [`wechat_photo.${ext}`, stored.relativePath, stored.url, mimeType, bytes.length, stored.driver, ts],
    ).catch(() => {});
    return stored;
  }

  /** 站内 /uploads/... 相对路径补全为完整地址，方便在微信里、RSS 和第三方客户端直接打开。 */
  function absoluteMediaUrl(url: string, siteOrigin: string) {
    const trimmed = String(url || '').trim();
    if (!trimmed) return trimmed;
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    if (trimmed.startsWith('/') && siteOrigin) return `${siteOrigin}${trimmed}`;
    return trimmed;
  }

  /** 微信 Bot 发布的说说默认分类（对应说说页的标签 / mood 字段）。 */
  async function momentCategory() {
    return String(await deps.optionValue('wx_moment_category', '')).trim().slice(0, 50);
  }

  const MAX_MOMENT_IMAGES = 9;

  /**
   * 发布说说（可带图）。微信图文会话与对外 HTTP 接口共用。
   *
   * images 支持图片 URL 数组，也兼容单张 imageUrl；站内已有媒体地址直接复用，
   * 网关缓存地址会下载进媒体库（moments 目录）再入库。
   */
  async function publishMoment(input: {
    content?: unknown;
    images?: unknown;
    imageUrl?: unknown;
    source?: unknown;
  }) {
    const content = String(input.content || '').trim();
    const raw = Array.isArray(input.images) ? input.images : input.imageUrl ? [input.imageUrl] : [];
    const candidates = raw.map((item) => String(item || '').trim()).filter(Boolean).slice(0, MAX_MOMENT_IMAGES);
    if (!content && !candidates.length) {
      throw new WechatServiceError(400, 'VALIDATION_ERROR', '说说内容或图片不能为空');
    }
    const siteOrigin = String(await deps.optionValue('site_url', config.appUrl)).trim().replace(/\/+$/, '');
    const category = await momentCategory();
    const images: string[] = [];
    for (const url of candidates) {
      // 本地媒体库存的是 /uploads/... 相对路径；对象存储或外部站点返回绝对地址。
      if (url.startsWith('/') || (siteOrigin && url.startsWith(`${siteOrigin}/`))) {
        images.push(absoluteMediaUrl(url, siteOrigin));
        continue;
      }
      const stored = await saveImageToLibrary(url, 'moments');
      images.push(absoluteMediaUrl(stored.url, siteOrigin));
    }
    const ts = deps.nowUnix();
    await deps.exec(
      `insert into ${table('moments')} (content, images, mood, source, author_id, visibility, created_at, updated_at)
       values ($1, $2::text[], $3, $4, $5, 'public', $6, $6)`,
      [content, images, category, String(input.source || 'wechat'), await adminUserId(), ts],
    );
    return { ok: true, published: true, content, images };
  }

  // -------------------------------------------------------------------------
  // 评论审核
  // -------------------------------------------------------------------------

  async function approveComment(commentId: number) {
    const before = await deps.one<{ post_id: number; status: string }>(
      `select post_id, status from ${table('comments')} where id = $1`, [commentId],
    ).catch(() => null);
    if (!before) throw new Error('评论不存在');
    await deps.exec(`update ${table('comments')} set status = 'approved', updated_at = $1 where id = $2`, [deps.nowUnix(), commentId]);
    if (before.status !== 'approved') {
      await deps.exec(`update ${table('posts')} set comment_count = comment_count + 1 where id = $1`, [before.post_id]).catch(() => {});
    }
    return '评论已通过审核';
  }

  async function rejectComment(commentId: number) {
    const before = await deps.one<{ post_id: number; status: string }>(
      `select post_id, status from ${table('comments')} where id = $1`, [commentId],
    ).catch(() => null);
    if (!before) throw new Error('评论不存在');
    await deps.exec(`update ${table('comments')} set status = 'trash', updated_at = $1 where id = $2`, [deps.nowUnix(), commentId]);
    if (before.status === 'approved') {
      await deps.exec(`update ${table('posts')} set comment_count = greatest(comment_count - 1, 0) where id = $1`, [before.post_id]).catch(() => {});
    }
    return '评论已拒绝';
  }

  async function pendingCommentLines() {
    const rows = await deps.many<{ id: number; post_title: string; author_name: string; content: string; created_at: number }>(
      `select c.id, coalesce(p.title, '未知文章') as post_title, c.author_name, c.content, c.created_at
       from ${table('comments')} c left join ${table('posts')} p on p.id = c.post_id
       where c.status in ('pending','spam') order by c.created_at desc limit 8`,
    ).catch(() => []);
    if (!rows.length) return '没有待处理的评论。';
    const lines = [`待处理评论 ${rows.length} 条：`, ''];
    for (const row of rows) {
      lines.push(`#${row.id} 《${row.post_title}》 ${row.author_name || '访客'}`);
      lines.push(String(row.content || '').slice(0, 120));
      lines.push(`回复 ${row.id} 内容   通过 ${row.id}   驳回 ${row.id}`);
      lines.push('');
    }
    return lines.join('\n');
  }

  // -------------------------------------------------------------------------
  // 主入口
  // -------------------------------------------------------------------------

  async function processWechatInbound(input: WechatInboundMessage) {
    const from = String(input.from || '').trim();
    if (!from) throw new WechatServiceError(400, 'VALIDATION_ERROR', '缺少发送者 ID');

    const allowed = await allowedTargets();
    if (allowed.length && !allowed.includes(from) && !(input.roomId && allowed.includes(String(input.roomId)))) {
      return { ok: true, ignored: true, reason: 'not_allowed' };
    }

    const key = sessionKey(input);
    const target = replyTarget(input);
    const text = String(input.text || '').trim();
    const isImage = input.type === 'image' || Boolean(input.imageUrl);

    const reply = async (content: string) => {
      await deps.sendText(target, content);
      return content;
    };

    // 1) 读取会话状态：图片处理、命令分支都要用。
    const session = await getSession(key);

    // 2) 图片：说说会话中作为配图，文章发布流程中作为封面，否则进媒体库。
    if (isImage) {
      const imageUrl = String(input.imageUrl || '').trim();
      if (!imageUrl) {
        await reply('没有拿到图片地址，稍后再试一次。');
        return { ok: true };
      }
      if (session?.stage === 'moment') {
        const images = session.images || [];
        if (images.length >= MAX_MOMENT_IMAGES) {
          await reply(`一条说说最多 ${MAX_MOMENT_IMAGES} 张图，先发「发布」发出去或「取消」。`);
          return { ok: true };
        }
        try {
          const stored = await saveImageToLibrary(imageUrl, 'moments');
          const siteOrigin = String(await deps.optionValue('site_url', config.appUrl)).trim().replace(/\/+$/, '');
          const fullUrl = absoluteMediaUrl(stored.url, siteOrigin);
          const next = [...images, fullUrl];
          await setSession(key, { ...session, images: next });
          await reply(`图片已加入说说（第 ${next.length}/${MAX_MOMENT_IMAGES} 张）：\n${fullUrl}\n\n继续发文字或图片，发「发布」发出去，「取消」取消。`);
        } catch (error) {
          await reply(`图片处理失败：${error instanceof Error ? error.message : '未知错误'}`);
        }
        return { ok: true };
      }
      try {
        const stored = await saveImageToLibrary(imageUrl, 'covers');
        if (session) {
          await setSession(key, { ...session, cover: stored.url });
          await reply(`图片已收到，将作为封面使用：\n${stored.url}\n\n继续按提示操作（/publish_done 结束正文，/publish_confirm 发布，/publish_cancel 取消）。`);
        } else {
          await reply(`图片已上传到媒体库：\n${stored.url}`);
        }
        return { ok: true };
      } catch (error) {
        await reply(`图片处理失败：${error instanceof Error ? error.message : '未知错误'}`);
        return { ok: true };
      }
    }

    if (!text) {
      await reply('收到空消息，发送「帮助」查看可用命令。');
      return { ok: true };
    }

    // 3) 控制指令优先于会话状态：/publish_confirm 这类必须随时可用。
    const parsed = parseCommand(text);
    let command = parsed.cmd;
    const commandRest = parsed.rest;

    // 「发布」在不同阶段意思不同：说说会话 → 发布说说；文章正文/确认阶段 → 写完了/确认发布。
    if (session?.stage === 'moment') {
      if (command === '/publish' || command === '/publish_done' || command === '/publish_confirm') {
        command = '/moment_confirm';
      }
    } else if (command === '/publish' && session) {
      if (session.stage === 'confirm') command = '/publish_confirm';
      else if (session.stage === 'body') command = '/publish_done';
    }

    if (command === '/help') {
      await reply(helpText());
      return { ok: true };
    }

    if (command === '/publish_cancel') {
      await setSession(key, null);
      await reply('已取消本次发布。');
      return { ok: true };
    }

    if (command === '/moment') {
      if (commandRest) {
        try {
          const result = await publishMoment({ content: commandRest });
          await reply(`说说已发布\n\n${result.content}`);
        } catch (error) {
          await reply(`发布失败：${error instanceof Error ? error.message : '未知错误'}`);
        }
        return { ok: true };
      }
      await setSession(key, { stage: 'moment', content: '', images: [] });
      await reply('好，开始写说说。\n\n发送文字或图片（最多 9 张），发「发布」发出去，「取消」取消。');
      return { ok: true };
    }

    if (command === '/moment_confirm') {
      if (!session || session.stage !== 'moment') {
        await reply('当前没有待发布的说说，先发「发说说」开始。');
        return { ok: true };
      }
      try {
        const result = await publishMoment({ content: session.content || '', images: session.images || [] });
        await setSession(key, null);
        const count = result.images.length;
        await reply(`说说已发布${count ? `（含 ${count} 张图）` : ''}\n\n${result.content || result.images.join('\n')}`);
      } catch (error) {
        await reply(`发布失败：${error instanceof Error ? error.message : '未知错误'}`);
      }
      return { ok: true };
    }

    if (command === '/stats') {
      const report = await deps.buildDailyReport();
      await reply(report.lines.join('\n'));
      return { ok: true };
    }

    if (command === '/refresh') {
      await reply('正在刷新 RSS 订阅源，请稍等…');
      try {
        const result = await deps.runFeedFetch({ force: true, trackProgress: true, cleanupOrphans: true });
        const failed = Number(result?.failed || 0);
        const failedUrls = Array.isArray(result?.failed_urls) ? result.failed_urls.slice(0, 5) : [];
        const lines = [
          '订阅源刷新完成',
          '',
          `订阅源: ${Number(result?.total || 0)}`,
          `抓取成功: ${Number(result?.fetched || 0)}`,
          `新增条目: ${Number(result?.new_items || 0)}`,
          `失败: ${failed}`,
          `清理无效订阅: ${Number(result?.pruned_subscriptions || 0)}`,
        ];
        if (failedUrls.length) {
          lines.push('', '失败明细（最近 5 条）：');
          for (const item of failedUrls) {
            const row = item as { feed_url?: string; error?: string };
            lines.push(`- ${row?.feed_url || ''} ${row?.error || ''}`);
          }
        }
        await reply(lines.join('\n'));
      } catch (error) {
        await reply(`刷新订阅失败：${error instanceof Error ? error.message : '未知错误'}`);
      }
      return { ok: true };
    }

    if (command === '/comments') {
      await reply(await pendingCommentLines());
      return { ok: true };
    }

    if (command === '/approve' || command === '/reject') {
      const id = deps.intParam(commandRest.split(/\s+/)[0] || '');
      if (!id) {
        await reply(`用法：${command === '/approve' ? '通过' : '驳回'} <评论ID>（也可以用 ${command} <评论ID>）`);
        return { ok: true };
      }
      try {
        const result = command === '/approve' ? await approveComment(id) : await rejectComment(id);
        await reply(`${result}（#${id}）`);
      } catch (error) {
        await reply(error instanceof Error ? error.message : '操作失败');
      }
      return { ok: true };
    }

    if (command === '/reply') {
      const rest = commandRest;
      const match = /^(\d+)\s+([\s\S]*)$/.exec(rest);
      if (!match) {
        await reply('用法：回复 <评论ID> <回复内容>（也可以用 /reply <评论ID> <回复内容>）');
        return { ok: true };
      }
      const commentId = deps.intParam(match[1]);
      const content = match[2].trim();
      if (!commentId || !content) {
        await reply('用法：回复 <评论ID> <回复内容>（也可以用 /reply <评论ID> <回复内容>）');
        return { ok: true };
      }
      try {
        const result = await deps.replyToAdminComment(commentId, await adminUserId(), { content });
        if (!result) {
          await reply(`评论 #${commentId} 不存在。`);
        } else {
          const notified = result.notified ? '（已邮件通知对方）' : '';
          await reply(`评论回复已发布${notified}（#${result.id}）`);
        }
      } catch (error) {
        await reply(`回复失败：${error instanceof Error ? error.message : '未知错误'}`);
      }
      return { ok: true };
    }

    if (command === '/ai') {
      const prompt = commandRest;
      if (!prompt) {
        await reply('用法：问 <你的问题>（也可以用 /ai <你的问题>）');
        return { ok: true };
      }
      const answer = await deps.callAiText([{ role: 'user', content: prompt }], 'chat', 0)
        .then((result) => result.content)
        .catch((error) => `AI 服务暂时不可用：${error instanceof Error ? error.message : '未知错误'}`);
      await reply(String(answer || '').slice(0, 4000));
      return { ok: true };
    }

    // 4) 引用回复：被引用的消息里带 #comment:<ID> 就当成回复该评论。
    const quoted = String(input.replyTo || '').trim();
    const quotedMatch = /#comment:(\d+)/i.exec(quoted);
    if (quotedMatch) {
      const commentId = deps.intParam(quotedMatch[1]);
      try {
        const result = await deps.replyToAdminComment(commentId, await adminUserId(), { content: text });
        await reply(result ? `评论回复已发布（#${result.id}）` : `评论 #${commentId} 不存在。`);
      } catch (error) {
        await reply(`回复失败：${error instanceof Error ? error.message : '未知错误'}`);
      }
      return { ok: true };
    }

    // 5) 分步发布流程。
    // 说说会话：除确认/取消外的文字都追加到说说内容。
    if (session?.stage === 'moment') {
      const content = [session.content, text].filter(Boolean).join('\n\n');
      await setSession(key, { ...session, content });
      await reply(`已收到，当前 ${content.length} 字、${(session.images || []).length} 张图。发「发布」发出去，「取消」取消。`);
      return { ok: true };
    }

    if (command === '/publish') {
      await setSession(key, { stage: 'title' });
      await reply('好，开始写文章。\n\n请发送标题（直接发文字即可）：');
      return { ok: true };
    }

    // /publish_done 在没有会话时不该被当成普通文字（否则会误发一条说说）
    if (command === '/publish_done' && !session) {
      await reply('当前没有进行中的发布，先发「发布」开始。');
      return { ok: true };
    }

    // /publish_confirm 必须在阶段分支之前处理：确认阶段的普通文字会被当成
    // 追加正文，放在后面的话这条确认指令会被自己吞掉。
    if (command === '/publish_confirm') {
      if (!session || session.stage !== 'confirm') {
        await reply('当前没有待发布的文章，先发「发布」开始。');
        return { ok: true };
      }
      try {
        const postId = await deps.createPost({
          title: session.title,
          content: session.content,
          status: 'publish',
          cover_url: session.cover || undefined,
        }, await adminUserId());
        const url = await postPublicUrl(postId);
        await setSession(key, null);
        await reply([
          '文章已发布 🎉',
          '',
          `标题：${session.title}`,
          `ID：${postId}`,
          url ? `链接：${url}` : '',
        ].filter(Boolean).join('\n'));
      } catch (error) {
        await reply(`发布失败：${error instanceof Error ? error.message : '未知错误'}`);
      }
      return { ok: true };
    }

    // 标题阶段
    if (session?.stage === 'title') {
      if (command === '/publish_done') {
        await reply('先把标题发给我，然后再写正文。');
        return { ok: true };
      }
      await setSession(key, { stage: 'body', title: text });
      await reply(`标题：${text}\n\n请发送正文（支持 Markdown，长文可以分多条连续发送）。\n写完发「写完了」我就准备发布。`);
      return { ok: true };
    }

    // 正文阶段：除 /publish_done 外的文字都当作正文追加
    if (session?.stage === 'body') {
      if (command === '/publish_done') {
        const content = String(session.content || '').trim();
        if (!session.title || !content) {
          await reply('标题或正文还是空的，重新发「发布」开始吧。');
          await setSession(key, null);
          return { ok: true };
        }
        await setSession(key, { ...session, stage: 'confirm' });
        const preview = content.slice(0, 200);
        await reply([
          '请确认发布：',
          '',
          `标题：${session.title}`,
          `字数：${content.length}`,
          session.cover ? `封面：${session.cover}` : '封面：未设置（可以现在发一张图片）',
          '',
          `正文开头：${preview}${content.length > 200 ? '…' : ''}`,
          '',
          '回复「确认发布」发布，「取消」取消。',
        ].join('\n'));
        return { ok: true };
      }
      const content = [session.content, text].filter(Boolean).join('\n\n');
      await setSession(key, { ...session, content });
      await reply(`已收到正文 ${content.length} 字。继续发送可追加，发送「写完了」结束正文。`);
      return { ok: true };
    }

    // 确认阶段：除 /publish_confirm、/publish_cancel 外的文字都当作追加正文
    if (session?.stage === 'confirm') {
      if (command === '/publish_done') {
        await reply('正文已经写完了，回复「确认发布」就能发布。');
        return { ok: true };
      }
      const content = [session.content, text].filter(Boolean).join('\n\n');
      await setSession(key, { ...session, content });
      await reply(`已追加 ${text.length} 字，现在共 ${content.length} 字。回复「确认发布」发布，「取消」取消。`);
      return { ok: true };
    }

    // 6) 其它文本：如果是纯文字且不在流程中，当说说发出去（跟 Telegram 一致）。
    if (!session) {
      const publishMoment = (await deps.optionValue('wx_publish_moment', 'true')) !== 'false';
      if (publishMoment) {
        const category = await momentCategory();
        await deps.exec(
          `insert into ${table('moments')} (content, images, mood, source, author_id, visibility, created_at, updated_at)
           values ($1, '{}'::text[], $2, 'wechat', 1, 'public', $3, $3)`, [text, category, deps.nowUnix()],
        ).catch(() => {});
        await reply(`说说已发布\n\n${text}`);
        return { ok: true };
      }
    }

    await reply('这条我还没处理。发送「帮助」看看能做什么。');
    return { ok: true };
  }

  /** 后台「测试连接」用：给主人发一条测试消息。 */
  async function testWechatConnection() {
    const owner = (await deps.optionValue('wechat_owner_id', '')).trim();
    if (!owner) throw new WechatServiceError(400, 'VALIDATION_ERROR', '请先填写「主人微信 ID」');
    const message = `Utterlog 微信测试消息 ${new Date().toLocaleString('zh-CN')}`;
    try {
      if (deps.sendTextStrict) await deps.sendTextStrict(owner, message);
      else if (!(await deps.sendText(owner, message))) throw new Error('网关未返回成功');
    } catch (error) {
      throw new WechatServiceError(502, 'GATEWAY_ERROR', wechatSendFailureMessage(error));
    }
    return { sent: true };
  }

  /** 后台用：把已上传的图片发回给主人，验证发图链路。 */
  async function testWechatImage(url: string) {
    const owner = (await deps.optionValue('wechat_owner_id', '')).trim();
    if (!owner) throw new WechatServiceError(400, 'VALIDATION_ERROR', '请先填写「主人微信 ID」');
    try {
      if (deps.sendImageStrict) await deps.sendImageStrict(owner, url, 'Utterlog 图片测试');
      else if (!(await deps.sendImage(owner, url, 'Utterlog 图片测试'))) throw new Error('网关未返回成功');
    } catch (error) {
      throw new WechatServiceError(502, 'GATEWAY_ERROR', wechatSendFailureMessage(error));
    }
    return { sent: true };
  }

  return { processWechatInbound, publishMoment, testWechatConnection, testWechatImage };
}

/** 生产实例：真实依赖。 */
const bot = createWechatBot(realDeps);

export const processWechatInbound = bot.processWechatInbound;
export const publishWechatMoment = bot.publishMoment;
export const testWechatConnection = bot.testWechatConnection;
export const testWechatImage = bot.testWechatImage;
