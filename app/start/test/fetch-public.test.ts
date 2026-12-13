import { describe, expect, test } from 'bun:test';
import { fetchPublicUrl, PublicFetchError } from '../src/backend/http/fetch-public';

/**
 * 统一出网抓取的 SSRF 防护。
 *
 * 这里抓的是**外部给过来的任意 URL**，第一位是 SSRF：内网地址必须进不去，
 * 而且不能只查入口 —— 一个公网地址 302 到 127.0.0.1 是最常见的绕过写法，
 * 所以每一跳都要重新校验。
 *
 * 测试不连外网：内网地址在发出请求之前就被拒了（IP 字面量直接判断，不做
 * DNS 解析），跳转链路用注入的假 fetch 模拟。
 *
 * 入口地址用文档保留的地址段（192.0.2.x / 203.0.113.x），它们是公网地址
 * 且不需要 DNS 解析 —— 真域名在离线环境里解析不出来，用不了。
 */

const PUBLIC_HOST = 'http://192.0.2.10';

function codeOf(err: unknown) {
  return err instanceof PublicFetchError ? err.code : 'NOT_PUBLIC_FETCH_ERROR';
}

describe('统一出网抓取：入口地址校验', () => {
  test('本机、内网、云元数据地址一律拒绝，而且不发出任何请求', async () => {
    const calls: string[] = [];
    const fakeFetch = async (url: string) => {
      calls.push(url);
      return new Response('ok');
    };
    for (const bad of [
      'http://127.0.0.1:9260/',
      'http://127.0.0.1:9260/api/v1/admin/stats',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
      'http://10.0.0.1/',
      'http://172.16.0.1/',
      'http://192.168.1.1/',
      'http://0.0.0.0/',
      'http://localhost/',
    ]) {
      await expect(fetchPublicUrl(bad, { fetchImpl: fakeFetch })).rejects.toThrow();
    }
    expect(calls).toEqual([]);
  });

  test('错误消息里不能出现内网地址本身', async () => {
    try {
      await fetchPublicUrl('http://127.0.0.1:9260/');
      throw new Error('本该抛错');
    } catch (err) {
      expect(codeOf(err)).toBe('UNSAFE_URL');
      expect((err as Error).message).not.toContain('127.0.0.1');
      expect((err as Error).message).not.toContain('9260');
    }
  });

  test('相对路径、缺协议、非 http 协议都拒绝', async () => {
    for (const bad of [
      '/api/v1/admin/stats',
      'example.com/feed.xml',
      'file:///etc/passwd',
      'ftp://example.com/x',
      'gopher://example.com/',
      'data:text/plain,hello',
    ]) {
      await expect(fetchPublicUrl(bad)).rejects.toThrow();
    }
  });

  test('URL 里夹带用户名密码的拒绝', async () => {
    await expect(fetchPublicUrl('http://user:pass@192.0.2.10/')).rejects.toThrow();
  });
});

describe('统一出网抓取：逐跳校验', () => {
  test('重定向到内网地址就停在那里 —— 第二跳根本不发出去', async () => {
    const calls: string[] = [];
    const fakeFetch = async (url: string) => {
      calls.push(url);
      return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:9260/api/v1/admin/stats' } });
    };
    try {
      await fetchPublicUrl(`${PUBLIC_HOST}/feed`, { fetchImpl: fakeFetch });
      throw new Error('本该抛错');
    } catch (err) {
      expect(codeOf(err)).toBe('UNSAFE_URL');
    }
    expect(calls).toEqual([`${PUBLIC_HOST}/feed`]);
  });

  test('重定向到本机地址同样拒绝', async () => {
    const fakeFetch = async () => new Response(null, { status: 302, headers: { location: 'http://[::1]/' } });
    await expect(fetchPublicUrl(`${PUBLIC_HOST}/feed`, { fetchImpl: fakeFetch })).rejects.toThrow();
  });

  test('相对地址按当前这一跳解析，跳转目标的参数要留着', async () => {
    const calls: string[] = [];
    const fakeFetch = async (url: string) => {
      calls.push(url);
      if (url.endsWith('/feed')) return new Response(null, { status: 302, headers: { location: '/next?page=2' } });
      return new Response('hello', { status: 200, headers: { 'content-type': 'text/plain' } });
    };
    const result = await fetchPublicUrl(`${PUBLIC_HOST}/feed`, { fetchImpl: fakeFetch });
    expect(result.finalUrl).toBe(`${PUBLIC_HOST}/next?page=2`);
    expect(await result.response.text()).toBe('hello');
    expect(calls).toEqual([`${PUBLIC_HOST}/feed`, `${PUBLIC_HOST}/next?page=2`]);
  });

  test('跳转次数有上限，超了报错', async () => {
    let calls = 0;
    const fakeFetch = async () => {
      calls += 1;
      return new Response(null, { status: 302, headers: { location: '/loop' } });
    };
    try {
      await fetchPublicUrl(`${PUBLIC_HOST}/feed`, { fetchImpl: fakeFetch, maxRedirects: 2 });
      throw new Error('本该抛错');
    } catch (err) {
      expect(codeOf(err)).toBe('TOO_MANY_REDIRECTS');
    }
    expect(calls).toBe(3);
  });

  test('请求本身用 manual 跳转 —— 自动跟随就绕过了逐跳校验', async () => {
    let init: RequestInit | undefined;
    const fakeFetch = async (_url: string, requestInit: RequestInit) => {
      init = requestInit;
      return new Response('ok', { status: 200 });
    };
    await fetchPublicUrl(`${PUBLIC_HOST}/feed`, { fetchImpl: fakeFetch });
    expect(init?.redirect).toBe('manual');
  });
});

describe('统一出网抓取：状态码、大小与超时', () => {
  test('对方返回错误状态码时，错误里带着状态码', async () => {
    const fakeFetch = async () => new Response('nope', { status: 404 });
    try {
      await fetchPublicUrl(`${PUBLIC_HOST}/feed`, { fetchImpl: fakeFetch });
      throw new Error('本该抛错');
    } catch (err) {
      expect(codeOf(err)).toBe('HTTP_ERROR');
      expect((err as PublicFetchError).status).toBe(404);
      expect((err as Error).message).toContain('404');
    }
  });

  test('声明的大小超上限就直接拒绝，不读正文', async () => {
    const fakeFetch = async () => new Response('small', { status: 200, headers: { 'content-length': '99999999' } });
    try {
      await fetchPublicUrl(`${PUBLIC_HOST}/feed`, { fetchImpl: fakeFetch, maxBytes: 1024 });
      throw new Error('本该抛错');
    } catch (err) {
      expect(codeOf(err)).toBe('TOO_LARGE');
    }
  });

  test('content-length 撒谎时，按实际字节数再卡一道', async () => {
    const fakeFetch = async () => new Response('x'.repeat(4096), { status: 200 });
    try {
      await fetchPublicUrl(`${PUBLIC_HOST}/feed`, { fetchImpl: fakeFetch, maxBytes: 1024 });
      throw new Error('本该抛错');
    } catch (err) {
      expect(codeOf(err)).toBe('TOO_LARGE');
    }
  });

  test('没超上限时正文照常给出来', async () => {
    const fakeFetch = async () => new Response('x'.repeat(10), { status: 200, headers: { 'content-type': 'text/plain' } });
    const result = await fetchPublicUrl(`${PUBLIC_HOST}/feed`, { fetchImpl: fakeFetch, maxBytes: 1024 });
    expect((await result.response.text()).length).toBe(10);
    expect(result.response.headers.get('content-type')).toContain('text/plain');
  });

  test('超时归到 TIMEOUT，不和网络错误混在一起', async () => {
    const fakeFetch = async () => {
      const err = new Error('The operation timed out');
      err.name = 'TimeoutError';
      throw err;
    };
    try {
      await fetchPublicUrl(`${PUBLIC_HOST}/feed`, { fetchImpl: fakeFetch });
      throw new Error('本该抛错');
    } catch (err) {
      expect(codeOf(err)).toBe('TIMEOUT');
    }
  });

  test('连不上归到 NETWORK_ERROR', async () => {
    const fakeFetch = async () => {
      throw new Error('connection refused');
    };
    try {
      await fetchPublicUrl(`${PUBLIC_HOST}/feed`, { fetchImpl: fakeFetch });
      throw new Error('本该抛错');
    } catch (err) {
      expect(codeOf(err)).toBe('NETWORK_ERROR');
    }
  });
});
