import { verifyAccessToken } from '../auth/jwt';
import { table } from '../config';
import { exec, many, nowUnix, one } from '../db/helpers';

export class NotificationServiceError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

function positiveId(value: unknown) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new NotificationServiceError(400, 'BAD_REQUEST', '通知 ID 无效');
  return id;
}

export async function createNotification(input: {
  userId?: number;
  type: string;
  title: string;
  content?: string;
  data?: Record<string, unknown>;
  createdAt?: number;
}) {
  const createdAt = input.createdAt || nowUnix();
  await exec(
    `insert into ${table('notifications')} (user_id, type, data, is_read, created_at)
     values ($1,$2,$3::jsonb,false,$4)`,
    [input.userId || 1, input.type, JSON.stringify({ title: input.title, content: input.content || '', ...(input.data || {}) }), createdAt],
  );
}

function notificationForResponse(row: Record<string, unknown>) {
  const raw = row.data;
  let data: Record<string, unknown> = {};
  if (raw && typeof raw === 'object') data = raw as Record<string, unknown>;
  else if (typeof raw === 'string') {
    try { data = JSON.parse(raw) as Record<string, unknown>; } catch { data = {}; }
  }
  return { ...row, data, title: String(data.title || ''), content: String(data.content || '') };
}

export async function listNotifications(userId: number, options: { page?: number; perPage?: number } = {}) {
  const page = Math.max(1, Math.floor(options.page || 1));
  const perPage = Math.min(500, Math.max(1, Math.floor(options.perPage || 20)));
  const totalRow = await one<{ count: string }>(
    `select count(*)::text as count from ${table('notifications')} where user_id = $1`, [userId],
  ).catch(() => null);
  const rows = await many<Record<string, unknown>>(
    `select * from ${table('notifications')} where user_id = $1 order by created_at desc, id desc limit $2 offset $3`,
    [userId, perPage, (page - 1) * perPage],
  ).catch(() => []);
  const total = Number(totalRow?.count || 0);
  return { rows: rows.map(notificationForResponse), meta: { total, page, per_page: perPage, total_pages: Math.max(1, Math.ceil(total / perPage)) } };
}

export async function unreadNotificationCount(userId: number) {
  const row = await one<{ count: string }>(
    `select count(*)::text as count from ${table('notifications')} where user_id = $1 and is_read = false`, [userId],
  ).catch(() => null);
  return Number(row?.count || 0);
}

export async function markNotificationRead(userId: number, value: unknown) {
  const id = positiveId(value);
  await exec(`update ${table('notifications')} set is_read = true where id = $1 and user_id = $2`, [id, userId]);
}

export async function markAllNotificationsRead(userId: number) {
  await exec(`update ${table('notifications')} set is_read = true where user_id = $1`, [userId]);
}

export async function deleteNotification(userId: number, value: unknown) {
  const id = positiveId(value);
  await exec(`delete from ${table('notifications')} where id = $1 and user_id = $2`, [id, userId]);
}

/**
 * 通知 SSE 的连接身份。
 *
 * 令牌版本要一起带上：连接期间要能判断「这把令牌是不是已经被作废了」。
 */
export type NotificationStreamSession = {
  userId: number;
  tokenVersion: number;
};

/**
 * 校验 SSE 令牌，返回连接身份。
 *
 * 除了签名与账号状态，还要比对令牌版本 —— 登出 / 改密码 / 封禁都会把
 * 用户的 token_version +1，之前签发的令牌当场作废。不比对的话，旧令牌在
 * 自己过期之前照样能开一条通知 SSE。
 */
export async function notificationStreamUser(token: string): Promise<NotificationStreamSession> {
  if (!token) throw new NotificationServiceError(401, 'UNAUTHORIZED', '缺少 token');
  try {
    const { userId, tokenVersion } = await verifyAccessToken(token);
    const user = await one<{ status: string; token_version: number }>(
      `select status, coalesce(token_version, 0) as token_version from ${table('users')} where id = $1`, [userId],
    );
    if (!user || user.status !== 'active') throw new Error('inactive user');
    if (Number(user.token_version || 0) !== Number(tokenVersion || 0)) throw new Error('stale token');
    return { userId, tokenVersion: Number(tokenVersion || 0) };
  } catch {
    throw new NotificationServiceError(401, 'UNAUTHORIZED', 'Token 无效或已过期');
  }
}

/**
 * 令牌是不是还有效（账号还在、状态正常、令牌版本没变）。
 */
export async function notificationTokenStillValid(userId: number, tokenVersion: number) {
  const user = await one<{ status: string; token_version: number }>(
    `select status, coalesce(token_version, 0) as token_version from ${table('users')} where id = $1`, [userId],
  ).catch(() => null);
  if (!user || user.status !== 'active') return false;
  return Number(user.token_version || 0) === Number(tokenVersion || 0);
}

const STREAM_PING_MS = 25_000;
const STREAM_TOKEN_CHECK_MS = 60_000;

/**
 * 通知 SSE。
 *
 * 连接开着的时候定期回查一次令牌：登出 / 改密码之后，旧连接要自己断开，
 * 否则通知会继续往一条已经作废的连接上推。
 */
export function notificationEventStream(session: NotificationStreamSession, options: { checkIntervalMs?: number } = {}) {
  const userId = session.userId;
  const tokenVersion = session.tokenVersion;
  let timer: ReturnType<typeof setInterval> | null = null;
  let checker: ReturnType<typeof setInterval> | null = null;
  const stop = () => {
    if (timer) clearInterval(timer);
    if (checker) clearInterval(checker);
    timer = null;
    checker = null;
  };
  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      controller.enqueue(encoder.encode(`: connected user=${userId}\n\n`));
      timer = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(`: ping ${Date.now()}\n\n`));
        } catch {
          stop();
        }
      }, STREAM_PING_MS);
      checker = setInterval(async () => {
        const valid = await notificationTokenStillValid(userId, tokenVersion).catch(() => false);
        if (valid) return;
        stop();
        try {
          controller.close();
        } catch {
          // 连接已经断了
        }
      }, options.checkIntervalMs ?? STREAM_TOKEN_CHECK_MS);
    },
    cancel() {
      stop();
    },
  });
  return new Response(stream, { headers: {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  } });
}
