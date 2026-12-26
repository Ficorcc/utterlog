import { table } from '../config';
import { sql } from '../db/client';
import { many, nowUnix, one } from '../db/helpers';
import { invalidateOptionCache, optionValue } from '../db/options';
import { sendConfiguredEmail } from '../email';
import { emailSite, noticeEmail } from '../email/templates';
import { resolveFaviconUrl } from '../media/favicon';
import { pickPublicOptions } from '../theme-context-fields';

const sensitiveSuffixes = ['_api_key', '_secret', '_token', '_pass', '_password', '_access_key', '_secret_key'];
const publicOptionAllowlist = new Set([
  'mapbox_access_token', 'footprint_mapbox_token', 'mapbox_api_url',
  'amap_js_api_key', 'amap_js_security_code',
]);

export function isSensitiveOptionName(name: string) {
  const key = name.trim().toLowerCase();
  if (!key || publicOptionAllowlist.has(key)) return false;
  if (['smtp_pass', 's3_access_key', 's3_secret_key', 'install_session'].includes(key)) return true;
  return sensitiveSuffixes.some((suffix) => key.endsWith(suffix));
}

/**
 * 时区字符串是否合法。
 *
 * 非法时区不能直接交给 `at time zone $2` —— Postgres 会让整条查询报错，
 * 而这个查询往往在渲染公开页的链路上，一挂就是整页 500。
 */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * 站点时区（带校验）。
 *
 * 全站只有这一份实现：以前 public-read.ts / services/analytics.ts /
 * analytics/rollup.ts 各有一份，其中只有 public-read 那份校验了合法性，
 * 其余两份会把配置里的非法时区原样交给 SQL。
 */
export async function siteTimeZone(): Promise<string> {
  const configured = (await optionValue('site_timezone', 'Asia/Shanghai')).trim() || 'Asia/Shanghai';
  return isValidTimeZone(configured) ? configured : 'Asia/Shanghai';
}

export async function readOptionMap(includeSensitive = false) {
  const rows = await many<{ name: string; value: string }>(`select name, value from ${table('options')} order by name asc`).catch(() => []);
  const result: Record<string, string> = {};
  for (const row of rows) {
    if (!includeSensitive && isSensitiveOptionName(row.name)) continue;
    result[row.name] = row.value;
  }
  result.site_timezone_effective = result.site_timezone || 'Asia/Shanghai';
  return result;
}

export async function readResolvedOptionMap(includeSensitive = false) {
  const result = await readOptionMap(includeSensitive);
  if (result.site_favicon) result.site_favicon = resolveFaviconUrl(result.site_favicon);
  return result;
}

/**
 * 公开接口（GET /api/v1/options）能拿到的 option。
 *
 * 这里是**允许名单**，不是「后缀像密钥就挡掉」的黑名单：黑名单挡不住
 * 微信 OpenID、Telegram 会话 id、站长邮箱、SMTP 主机名、AI 服务配置
 * 这些不以密钥后缀结尾的键 —— 匿名访客一次请求就能把整张表拖走。
 *
 * 白名单与主题上下文同源（前台代码真的读到的键），见 theme-context-fields。
 * 后台要读整张表走管理员接口，不走这里。
 */
export async function readPublicOptionMap() {
  return pickPublicOptions(await readOptionMap(false));
}

export async function readPublicResolvedOptionMap() {
  const result = await readPublicOptionMap();
  if (result.site_favicon) result.site_favicon = resolveFaviconUrl(result.site_favicon);
  return result;
}

/**
 * 批量写 option。
 *
 * 以前是逐键 `await exec(insert ...)`：生产库 ul_options 有 217 个键，
 * 一次后台保存就是 217 次串行往返；中途失败则前一半已生效、后一半没生效，
 * 而且**没有任何回滚**。
 *
 * 现在改成事务里的一条多行 upsert（`unnest` 三个数组 + ON CONFLICT）：
 *   - 一次往返写完全部键；
 *   - 事务保证「要么全写进去，要么全没写」；
 *   - 维度名与值全部走占位符，不拼进 SQL 文本。
 *
 * 缓存失效放在**事务提交之后**统一做：写完立刻生效的语义保持不变，
 * 但事务回滚时不会把缓存清成「查不到」再让下一次请求重新填。
 */
export async function writeOptionMap(input: Record<string, unknown>) {
  const now = nowUnix();
  const names: string[] = [];
  const values: string[] = [];
  for (const [key, raw] of Object.entries(input)) {
    let value = typeof raw === 'string' ? raw : String(raw ?? '');
    if (key === 'site_favicon') value = resolveFaviconUrl(value) || value;
    names.push(key);
    values.push(value);
  }
  if (!names.length) return;
  await sql.begin(async (tx) => {
    await tx.unsafe(
      `insert into ${table('options')} (name, value, created_at, updated_at)
       select n.name, n.value, $3, $3
       from unnest($1::text[], $2::text[]) as n(name, value)
       on conflict (name) do update set value = excluded.value, updated_at = excluded.updated_at`,
      [names, values, now],
    );
  });
  // 选项有进程内缓存：后台改完设置必须立刻生效，不能等 TTL 到期。
  // 统一在事务提交后清 —— 事务失败时数据没变，缓存也不该被动。
  for (const key of names) invalidateOptionCache(key);
}

export class OptionServiceError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export async function sendTestEmail(userId: number, input: Record<string, unknown>) {
  let to = String(input.to || '').trim();
  if (!to) to = (await optionValue('admin_email', '')).trim();
  if (!to) {
    const user = await one<{ email: string }>(`select email from ${table('users')} where id = $1`, [userId]).catch(() => null);
    to = String(user?.email || '').trim();
  }
  if (!to) throw new OptionServiceError(400, 'VALIDATION_ERROR', '测试收件人不能为空，请先填写管理员邮箱或当前用户邮箱');
  const site = await emailSite();
  await sendConfiguredEmail(to, `${site.title} - 测试邮件`, noticeEmail(site, {
    heading: '邮件服务配置成功',
    lines: ['如果你收到这封邮件，说明 Utterlog 的邮件发送通道已经可以正常工作。',
            '这封信同时也是模板样式的预览 —— 通知类邮件都会长这个样子。'],
    actionUrl: site.url,
    actionLabel: '访问站点',
  }));
  return { sent: true, message: `测试邮件已发送到 ${to}`, to };
}
