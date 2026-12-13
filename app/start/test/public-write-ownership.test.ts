import { describe, expect, test } from 'bun:test';
import {
  clearLikeGuard,
  commentOwnerCookieName,
  commentOwnerHash,
  issueCommentOwnerCookie,
  likeGuardHit,
  markLikeGuard,
  readCommentOwnerCookie,
  resetLikeGuards,
} from '../src/backend/services/public-write';
import { readCommentLikeToken } from '../src/backend/services/comment-likes';

/**
 * 匿名评论编辑的归属凭证。
 *
 * 以前凭证是客户端自报的 visitor_id，谁拿到这个值谁就能改那条评论。
 * 现在凭证由服务端签发（HttpOnly Cookie），客户端拿不到 visitor_id 本身，
 * 也伪造不出别的评论的凭证。
 */
describe('评论归属凭证', () => {
  test('服务端签发的凭证能被读回来', () => {
    const cookie = issueCommentOwnerCookie(42, 'visitor-abc');
    const request = new Request('https://example.com/api/v1/comments/42/edit', {
      headers: { cookie: `${commentOwnerCookieName(42)}=${cookie}` },
    });
    const owner = readCommentOwnerCookie(request, 42);
    expect(owner?.ownerHash).toBe(commentOwnerHash('visitor-abc'));
  });

  test('签名不对的凭证读不出来', () => {
    const cookie = issueCommentOwnerCookie(42, 'visitor-abc');
    const forged = `${cookie.slice(0, -4)}0000`;
    const request = new Request('https://example.com/api/v1/comments/42/edit', {
      headers: { cookie: `${commentOwnerCookieName(42)}=${forged}` },
    });
    expect(readCommentOwnerCookie(request, 42)).toBeNull();
  });

  test('别人的凭证不能用来认领这条评论', () => {
    const cookie = issueCommentOwnerCookie(42, 'visitor-abc');
    const request = new Request('https://example.com/api/v1/comments/43/edit', {
      headers: { cookie: `${commentOwnerCookieName(43)}=${cookie}` },
    });
    expect(readCommentOwnerCookie(request, 43)).toBeNull();
  });

  test('没有 Cookie 时读出来是空', () => {
    const request = new Request('https://example.com/api/v1/comments/42/edit');
    expect(readCommentOwnerCookie(request, 42)).toBeNull();
  });
});

describe('点赞短窗口去重', () => {
  test('窗口内重复命中，清掉之后不再命中', () => {
    resetLikeGuards();
    const key = 'comment:1:1.2.3.4';
    expect(likeGuardHit(key)).toBe(false);
    markLikeGuard(key);
    expect(likeGuardHit(key)).toBe(true);
    clearLikeGuard(key);
    expect(likeGuardHit(key)).toBe(false);
  });
});

describe('点赞访客 token', () => {
  test('cookie 里已有 token 就沿用同一个', () => {
    const token = 'a'.repeat(32);
    const request = new Request('https://example.com/api/v1/comments/1/like', {
      headers: { cookie: `utterlog_comment_like=${token}` },
    });
    const first = readCommentLikeToken(request);
    const second = readCommentLikeToken(request);
    expect(first.value).toBe(token);
    expect(first.created).toBe(false);
    expect(second.value).toBe(token);
  });

  test('cookie 缺失时才新造一个', () => {
    const request = new Request('https://example.com/api/v1/comments/1/like');
    const visitor = readCommentLikeToken(request);
    expect(visitor.created).toBe(true);
    expect(visitor.value).toMatch(/^[a-f0-9]{32}$/i);
  });
});
