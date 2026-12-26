import { describe, expect, test } from 'bun:test';
import { firstReadyMap, type MapAdapter } from '../src/web/lib/map-race';

type FakeAdapter = MapAdapter & { destroyed: boolean; name: string };
function fake(name: string): FakeAdapter {
  return { name, destroyed: false, destroy() { this.destroyed = true; } };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('多地图并行竞速 firstReadyMap', () => {
  test('先 ready 的胜出，慢的那个随后 ready 时立即销毁', async () => {
    const fast = deferred<void>();
    const slow = deferred<void>();
    const fastAdapter = fake('mapbox');
    const slowAdapter = fake('amap');

    const winner = firstReadyMap<FakeAdapter>([
      { provider: 'mapbox', load: async () => ({ adapter: fastAdapter, ready: fast.promise }) },
      { provider: 'amap', load: async () => ({ adapter: slowAdapter, ready: slow.promise }) },
    ]);
    fast.resolve();
    expect((await winner).provider).toBe('mapbox');
    expect(slowAdapter.destroyed).toBe(false);
    slow.resolve();
    await sleep(10);
    expect(slowAdapter.destroyed).toBe(true);
    expect(fastAdapter.destroyed).toBe(false);
  });

  test('一个 provider 鉴权失败不拖垮另一个，最终由成功者胜出', async () => {
    const ok = deferred<void>();
    const okAdapter = fake('amap');
    const winner = firstReadyMap<FakeAdapter>([
      { provider: 'mapbox', load: async () => { throw new Error('401 Invalid Token'); } },
      { provider: 'amap', load: async () => ({ adapter: okAdapter, ready: ok.promise }) },
    ]);
    ok.resolve();
    expect((await winner).provider).toBe('amap');
    expect(okAdapter.destroyed).toBe(false);
  });

  test('超时会把已创建的实例全部销毁，避免后台持续请求瓦片', async () => {
    const adapter = fake('mapbox');
    const never = new Promise<void>(() => {});
    await expect(firstReadyMap<FakeAdapter>(
      [{ provider: 'mapbox', load: async () => ({ adapter, ready: never }) }],
      { timeoutMs: 30 },
    )).rejects.toThrow('超时');
    expect(adapter.destroyed).toBe(true);
  });

  test('全部失败时抛错，交给调用方显示降级提示', async () => {
    await expect(firstReadyMap<FakeAdapter>([
      { provider: 'mapbox', load: async () => { throw new Error('401'); } },
      { provider: 'amap', load: async () => { throw new Error('403'); } },
    ])).rejects.toThrow('全部地图服务加载失败');
  });
});
