/**
 * 多个地图服务并行竞速：谁先 ready 用谁，慢的那个销毁，全部失败则降级。
 *
 * 与简单的 Promise.race 不同点：
 *   1. 某个 provider 鉴权失败 / 脚本加载失败时，不立即判负，继续等另一个；
 *   2. 超时的 provider 实例也要 destroy，不能留着后台持续请求瓦片；
 *   3. 胜出者确定后才创建的慢实例，一旦 ready 立刻销毁，避免双层地图。
 */
export type MapAdapter = {
  destroy: () => void;
};

export type MapLoadTask<T extends MapAdapter> = {
  provider: string;
  load: () => Promise<{ adapter: T; ready: Promise<void> }>;
};

export async function firstReadyMap<T extends MapAdapter>(
  tasks: MapLoadTask<T>[],
  options: { timeoutMs?: number; onProviderError?: (provider: string, error: unknown) => void } = {},
): Promise<{ provider: string; adapter: T }> {
  const { timeoutMs = 12000, onProviderError } = options;
  if (!tasks.length) throw new Error('未配置地图服务');

  const created = new Set<T>();
  const destroyAll = () => {
    for (const adapter of created) {
      try { adapter.destroy(); } catch { /* 销毁失败不应阻断另一个 provider */ }
    }
    created.clear();
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    let remaining = tasks.length;
    const errors: unknown[] = [];
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      destroyAll();
      reject(new Error('地图加载超时'));
    }, timeoutMs);
    const finish = () => clearTimeout(timer);

    for (const { provider, load } of tasks) {
      Promise.resolve().then(load).then(
        ({ adapter, ready }) => {
          created.add(adapter);
          return ready.then(() => ({ provider, adapter }));
        },
      ).then(
        (result) => {
          if (settled) {
            result.adapter.destroy();
            created.delete(result.adapter);
            return;
          }
          settled = true;
          finish();
          created.delete(result.adapter);
          resolve(result);
        },
        (error) => {
          onProviderError?.(provider, error);
          errors.push(error);
          remaining -= 1;
          if (remaining === 0 && !settled) {
            settled = true;
            finish();
            destroyAll();
            reject(new AggregateError(errors, '全部地图服务加载失败'));
          }
        },
      );
    }
  });
}
