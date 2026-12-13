import { createFileRoute } from '@tanstack/react-router';
import { requestIp } from '@backend/request-ip';
import { checkPublicWriteThrottle } from '../../../server/public-write-throttle';

/**
 * CSP 违规上报端点。
 *
 * 策略里挂了 `report-uri /api/v1/csp-report`，浏览器一旦遇到被 CSP 拦下的
 * 资源就会自动 POST 一条过来（`application/csp-report`）。这比让人盯着
 * 控制台看要靠谱 —— 违规事件不会自己跳出来，而漏掉一个域名的后果是
 * 「某个脚本静默不执行，页面看着完全正常」。
 *
 * report-only 模式（UTTERLOG_CSP_MODE=report）下这个端点是灰度的唯一
 * 数据来源：资源照常加载，但违规照样上报，所以能安全地观察一整天。
 *
 * 上报内容进 journald（stdout/stderr 由 systemd 收走），不落库 ——
 * 违规事件量很小，但没必要为此建表。
 */

/** 一条上报里最关心的字段：哪个指令拦的、拦的是哪个 URL。 */
type CspReportBody = {
  'document-uri'?: string;
  'document-url'?: string;
  'referrer'?: string;
  'violated-directive'?: string;
  'effective-directive'?: string;
  'original-policy'?: string;
  'disposition'?: string;
  'blocked-uri'?: string;
  'status-code'?: number;
  'source-file'?: string;
  'line-number'?: number;
  'column-number'?: number;
  'sample'?: string;
};

/** 单条上报里可能被塞进任意长度的东西 —— 截断，避免日志被撑爆。 */
function clip(value: unknown, max = 300): string {
  return String(value ?? '').slice(0, max);
}

/**
 * 从上报正文里抽出「哪些域名被拦了」。
 *
 * 域名维度比整条 JSON 有用：灰度期间要回答的问题是「还有哪个第三方域名
 * 没进白名单」，而不是逐条读 JSON。
 */
function blockedHost(report: CspReportBody): string {
  const raw = clip(report['blocked-uri'] || '', 400);
  if (!raw || raw === 'inline' || raw === 'eval' || raw === 'data') return raw;
  try {
    return new URL(raw).host;
  } catch {
    return raw;
  }
}

export const Route = createFileRoute('/api/v1/csp-report')({ server: { handlers: {
  POST: async ({ request }) => {
    // 浏览器可能一次风暴式上报，别让报告端点本身变成放大器。
    const throttled = checkPublicWriteThrottle('csp:report', requestIp(request));
    if (throttled) return throttled;

    const text = await request.text().catch(() => '');
    let report: CspReportBody = {};
    try {
      const parsed = text ? JSON.parse(text) : {};
      // 浏览器的 application/csp-report 正文把字段包在 `csp-report` 这一层里：
      // {"csp-report":{"blocked-uri":"…","effective-directive":"…"}}
      // 不解开这一层的话，每个字段都读成 undefined，日志里全是 unknown。
      // 有些实现直接平铺字段，两种形状都认。
      const nested = (parsed as { 'csp-report'?: unknown })?.['csp-report'];
      report = (nested && typeof nested === 'object' ? nested : parsed) as CspReportBody;
    } catch {
      // 正文不是合法 JSON —— 也记一条，别把解析失败的证据丢掉。
      console.warn('[csp-report] unparsable report body', clip(text, 200));
      return new Response(null, { status: 204 });
    }

    const directive = clip(report['effective-directive'] || report['violated-directive'] || '', 120);
    const host = blockedHost(report);
    const disposition = clip(report['disposition'] || '', 40);
    // disposition=report 表示这条是 report-only 模式下上报的（没真的被拦）；
    // enforce 表示资源真的被挡住了 —— 这两种要分开看。
    console.warn(
      `[csp-report] ${disposition || 'unknown'} ${directive || 'unknown'} blocked=${host || 'unknown'} `
      + `doc=${clip(report['document-uri'] || report['document-url'] || '', 200)}`,
    );

    return new Response(null, { status: 204 });
  },
} } });
