import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 反代必须只认自己盖上去的真实客户端 IP。
 *
 * 背景（2026-12-12 审计实测复现）：
 *   app/start/src/backend/request-ip.ts 按 eo-client-ip → true-client-ip →
 *   x-real-ip → cf-connecting-ip → x-forwarded-for 的顺序，取第一个存在的头
 *   当访客 IP。而访客自带这些头、反代原样透传时，IP 就成了访客说了算：
 *   实测一次带 EO-Client-IP 的 /track 上报，ul_access_logs 里立刻多出一行
 *   ip=203.0.113.77。后果是后台登录 10 次/分的爆破限流、评论垃圾阈值、
 *   IP 封禁、属地统计全部形同虚设。
 *
 * 修法在反代这一层（现网 /etc/frankenphp/Caddyfile 与仓库里的两份模板）：
 * 把访客自带的伪造头摘掉，再把真实对端 IP 盖上去。
 *
 * 现网那份 Caddyfile 在仓库之外，所以这里锁住仓库里的模板 —— 模板被改回
 * 去，下次照着模板改现网就会把漏洞带回去。
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..', '..');

const TEMPLATES = [
  'deploy/caddy/Caddyfile',
  'deploy/Caddyfile.example',
];

/** 这些头都能被访客伪造成自己的 IP，必须在反代里摘掉。 */
const SPOOFABLE = ['EO-Client-IP', 'True-Client-IP', 'CF-Connecting-IP'];

/** 反代必须自己盖上真实 IP，不能沿用访客带来的。 */
const REQUIRED_SET = ['X-Real-IP', 'X-Forwarded-For'];

describe('Caddy 模板：客户端 IP 只认反代盖的', () => {
  for (const template of TEMPLATES) {
    describe(template, () => {
      const config = readFileSync(join(REPO_ROOT, template), 'utf8');

      test('摘掉可伪造的 CDN 头', () => {
        for (const header of SPOOFABLE) {
          expect(config).toContain(`header_up -${header}`);
        }
      });

      test('用反代看到的真实对端 IP 盖回去', () => {
        for (const header of REQUIRED_SET) {
          expect(config).toMatch(new RegExp(`header_up ${header} \\{remote_host\\}`));
        }
      });

      test('每个反代到应用的块都做了同样的处理', () => {
        const proxyBlocks = config.split('reverse_proxy 127.0.0.1:9260').length - 1;
        expect(proxyBlocks).toBeGreaterThan(0);
        for (const header of [...SPOOFABLE, ...REQUIRED_SET]) {
          const count = (config.match(new RegExp(`header_up -?${header}\\b`, 'g')) || []).length;
          expect(count).toBe(proxyBlocks);
        }
      });
    });
  }
});
