import { describe, expect, test } from 'bun:test';
import { avatarCandidates, siteAvatarUrl } from '../src/backend/services/avatar';

/**
 * 评论者头像的候选链。
 *
 * 候选链是「按序试」的：第一家不返回 404，链条就停在它上面 —— 每多一家
 * 外部服务，就等于每浏览一条评论多把访客的 IP 送出去一次。原来的链子有
 * 五家外部服务（Utterlog 自带之后的 Cravatar / Weavatar / Libravatar /
 * Loli.net / Gravatar），其中 Libravatar 会 302、Loli.net 直接 404，
 * Gravatar.com 又把访客的邮箱哈希交给第三方。
 *
 * 现在站点自己的图床排在最前面，外部只留 Cravatar 与 Weavatar 两家。
 */
describe('评论者头像候选链', () => {
  test('站点自己的图床排在外部平台前面', () => {
    const chain = avatarCandidates('friend@example.com', '', 64);
    expect(chain.length).toBeGreaterThan(0);
    const own = chain.findIndex((url) => url.includes('img.ficor.net'));
    expect(own).toBeGreaterThanOrEqual(0);
    for (const url of chain.slice(own + 1)) {
      expect(url.includes('cravatar.cn') || url.includes('weavatar.com')).toBe(true);
    }
  });

  test('不可达或者会把哈希交给第三方的平台出局了', () => {
    const chain = avatarCandidates('friend@example.com', '', 64);
    const joined = chain.join(' ');
    expect(joined).not.toContain('gravatar.com');
    expect(joined).not.toContain('libravatar');
    expect(joined).not.toContain('loli.net');
  });

  test('只留 Cravatar 与 Weavatar 两家外部平台', () => {
    const chain = avatarCandidates('friend@example.com', '', 64);
    const external = chain.filter((url) => !url.includes('img.ficor.net'));
    expect(external.length).toBe(2);
    expect(external.some((url) => url.includes('cravatar.cn'))).toBe(true);
    expect(external.some((url) => url.includes('weavatar.com'))).toBe(true);
  });

  test('本站注册用户自己上传的头像排在最前面', () => {
    const chain = avatarCandidates('friend@example.com', 'https://blog.example.com/uploads/me.png', 64);
    expect(chain[0]).toBe('https://blog.example.com/uploads/me.png');
  });

  test('没有邮箱时链子是空的（前端退回昵称首字占位）', () => {
    expect(avatarCandidates('', '', 64)).toEqual([]);
  });

  test('邮箱明文不会出现在任何一个候选地址里', () => {
    const chain = avatarCandidates('friend@example.com', '', 64);
    expect(chain.join(' ')).not.toContain('friend@example.com');
  });

  test('站点图床地址只认 md5 哈希', () => {
    const url = siteAvatarUrl('friend@example.com', 64);
    expect(url).toContain('img.ficor.net');
    expect(url).not.toContain('friend@example.com');
    expect(siteAvatarUrl('', 64)).toBe('');
  });
});
