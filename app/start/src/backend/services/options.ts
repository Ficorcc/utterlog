import { table } from '../config';
import { exec, many, nowUnix, one } from '../db/helpers';
import { invalidateOptionCache, optionValue } from '../db/options';
import { sendConfiguredEmail } from '../email';
import { emailSite, noticeEmail } from '../email/templates';
import { resolveFaviconUrl } from '../media/favicon';
import { pickPublicOptions } from '../theme-context-fields';

const sensitiveSuffixes = ['_api_key', '_secret', '_token', '_pass', '_password', '_access_key', '_secret_key'];
const publicOptionAllowlist = new Set(['mapbox_access_token', 'footprint_mapbox_token', 'mapbox_api_url']);

export function isSensitiveOptionName(name: string) {
  const key = name.trim().toLowerCase();
  if (!key || publicOptionAllowlist.has(key)) return false;
  if (['smtp_pass', 's3_access_key', 's3_secret_key', 'install_session'].includes(key)) return true;
  return sensitiveSuffixes.some((suffix) => key.endsWith(suffix));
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

export async function writeOptionMap(input: Record<string, unknown>) {
  const now = nowUnix();
  for (const [key, raw] of Object.entries(input)) {
    let value = typeof raw === 'string' ? raw : String(raw ?? '');
    if (key === 'site_favicon') value = resolveFaviconUrl(value) || value;
    await exec(
      `insert into ${table('options')} (name, value, created_at, updated_at)
       values ($1,$2,$3,$3)
       on conflict (name) do update set value = excluded.value, updated_at = excluded.updated_at`,
      [key, value, now],
    );
    // 选项有进程内缓存：后台改完设置必须立刻生效，不能等 TTL 到期。
    invalidateOptionCache(key);
  }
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
