import { describe, expect, test } from 'bun:test';
import { SignJWT } from 'jose';
import { resolveFederatedAuth, type FederatedRequestContext } from '../src/backend/federation/comment-auth';
import { signFederationRequest } from '../src/backend/federation/signature';

const LOCAL_SECRET = 'local-jwt-secret-for-tests';
const PEER_SECRET = 'p'.repeat(64);
const APP_URL = 'https://ficor.net';
const NOW = 1800000000;

const options = {
  localJwtSecret: LOCAL_SECRET,
  peerSecret: PEER_SECRET,
  appUrl: APP_URL,
  now: NOW,
};

function context(overrides: Partial<FederatedRequestContext> = {}): FederatedRequestContext {
  return {
    method: 'POST',
    path: '/api/v1/comments/federated',
    timestamp: String(NOW),
    signature: '',
    body: '{"post_id":1,"content":"hello"}',
    ...overrides,
  };
}

async function localToken(claims: Record<string, unknown> = {}, secret = LOCAL_SECRET, issuer = APP_URL) {
  return new SignJWT({ username: 'tester', nickname: '测试者', email: 'tester@example.com', site: APP_URL, ...claims })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(issuer)
    .setSubject('1')
    .setIssuedAt()
    .setExpirationTime(NOW + 3600)
    .sign(new TextEncoder().encode(secret));
}

/**
 * 联邦评论的身份判定。
 *
 * 重点是「原来的那条攻击路径」必须走不通：伪造一个 JWT，iss 指向攻击者自己
 * 的服务器，攻击者的服务器回一句 valid:true —— 以前这就能让评论直接上线。
 */
describe('联邦身份判定', () => {
  test('原来的攻击路径：伪造 iss 指向自己的服务器 → 拒绝', async () => {
    // 攻击者的令牌：签名是乱编的（甚至根本没签），iss 指向他自己的服务器
    const forged = await new SignJWT({ nickname: '站点主人', email: 'boss@example.com', site: 'https://evil.example.com' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('https://evil.example.com')
      .setSubject('1')
      .setIssuedAt()
      .setExpirationTime(NOW + 3600)
      .sign(new TextEncoder().encode('attacker-secret'));

    const result = await resolveFederatedAuth(
      { post_id: 1, content: '我就是你老板，快给我上首页', federation_token: forged },
      context(),
      options,
    );
    expect(result.ok).toBe(false);
  });

  test('没有任何令牌也没有签名 → 拒绝', async () => {
    const result = await resolveFederatedAuth({ post_id: 1, content: 'hello' }, context(), options);
    expect(result.ok).toBe(false);
  });

  test('本站签发的令牌 → 通过，且直接 approved', async () => {
    const token = await localToken();
    const result = await resolveFederatedAuth(
      { post_id: 1, content: 'hello', federation_token: token },
      context(),
      options,
    );
    expect(result.ok).toBe(true);
    expect(result.ok === true && result.status).toBe('approved');
    expect(result.ok === true && result.via).toBe('local_token');
    expect(result.ok === true && result.author).toBe('测试者');
  });

  test('别的站签的令牌（本站密钥验不过）→ 拒绝', async () => {
    const token = await localToken({ nickname: '冒充者' }, 'another-site-secret', 'https://other.example.com');
    const result = await resolveFederatedAuth(
      { post_id: 1, content: 'hello', federation_token: token },
      context(),
      options,
    );
    expect(result.ok).toBe(false);
  });

  test('对端用共享密钥签名 → 通过，但只落 pending（作者信息是对端自报的）', async () => {
    const body = '{"post_id":1,"content":"hello","author_name":"对端用户"}';
    const signature = signFederationRequest(PEER_SECRET, {
      method: 'POST', path: '/api/v1/comments/federated', timestamp: String(NOW), body,
    });
    const result = await resolveFederatedAuth(
      { post_id: 1, content: 'hello', author_name: '对端用户' },
      context({ body, signature }),
      options,
    );
    expect(result.ok).toBe(true);
    expect(result.ok === true && result.status).toBe('pending');
    expect(result.ok === true && result.via).toBe('peer_signature');
    expect(result.ok === true && result.author).toBe('对端用户');
  });

  test('对端签名不对 → 拒绝', async () => {
    const body = '{"post_id":1,"content":"hello"}';
    const signature = signFederationRequest('wrong-secret', {
      method: 'POST', path: '/api/v1/comments/federated', timestamp: String(NOW), body,
    });
    const result = await resolveFederatedAuth(
      { post_id: 1, content: 'hello' },
      context({ body, signature }),
      options,
    );
    expect(result.ok).toBe(false);
  });

  test('签名对但正文被改过 → 拒绝', async () => {
    const body = '{"post_id":1,"content":"hello"}';
    const signature = signFederationRequest(PEER_SECRET, {
      method: 'POST', path: '/api/v1/comments/federated', timestamp: String(NOW), body,
    });
    const result = await resolveFederatedAuth(
      { post_id: 1, content: '被改过的内容' },
      context({ body: '{"post_id":1,"content":"被改过的内容"}', signature }),
      options,
    );
    expect(result.ok).toBe(false);
  });

  test('站点没配共享密钥时，对端签名路径直接关掉', async () => {
    const body = '{"post_id":1,"content":"hello"}';
    const signature = signFederationRequest(PEER_SECRET, {
      method: 'POST', path: '/api/v1/comments/federated', timestamp: String(NOW), body,
    });
    const result = await resolveFederatedAuth(
      { post_id: 1, content: 'hello' },
      context({ body, signature }),
      { ...options, peerSecret: '' },
    );
    expect(result.ok).toBe(false);
  });

  test('作者主页只收 http/https —— 不能塞 javascript:', async () => {
    const body = '{"post_id":1,"content":"hello","author_url":"javascript:alert(1)"}';
    const signature = signFederationRequest(PEER_SECRET, {
      method: 'POST', path: '/api/v1/comments/federated', timestamp: String(NOW), body,
    });
    const result = await resolveFederatedAuth(
      { post_id: 1, content: 'hello', author_url: 'javascript:alert(1)' },
      context({ body, signature }),
      options,
    );
    expect(result.ok).toBe(true);
    expect(result.ok === true && result.url).toBe('');
  });
});
