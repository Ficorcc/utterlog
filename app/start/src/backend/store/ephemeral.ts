type Item = {
  value: string;
  expiresAt: number;
};

/**
 * 内存表的条目数上限。
 *
 * 这张表原来只有 TTL 和每分钟一次的 GC，没有条数上限：每个验证码请求都往里写
 * 一条，匿名接口被脚本刷一轮，表就在 TTL 到期前一直涨 —— 涨的是内存，不是
 * 数据。给一个硬上限：写满了先淘汰已经过期的条目，实在腾不出位置就拒绝写入
 * （调用方要能知道写没写进去，不能假装存上了）。
 *
 * 5000 条的量级：验证码 TTL 300 秒，正常流量下的写入量远达不到这个数；真被打满
 * 说明有脚本在刷，这时候宁可让接口报错也不能把内存吃光。
 */
export const EPHEMERAL_MAX_ITEMS = 5000;

class MemoryStore {
  private items = new Map<string, Item>();

  constructor() {
    // GC 是整表扫。5000 条每分钟扫一次完全够用（一次 map 迭代加一个时间比较），
    // 不值得为了这个上限再引一套分桶索引 —— 淘汰逻辑只在写满时才走到。
    setInterval(() => this.gc(), 60_000).unref();
  }

  async get(key: string) {
    const item = this.items.get(key);
    if (!item) return null;
    if (item.expiresAt > 0 && Date.now() > item.expiresAt) {
      this.items.delete(key);
      return null;
    }
    return item.value;
  }

  /**
   * 写一条。返回 false 表示没写进去 —— 表满了又没有过期条目可淘汰。
   *
   * 覆盖已存在的 key 不占新名额，所以先判断 key 在不在。
   */
  async set(key: string, value: string, ttlSeconds = 0): Promise<boolean> {
    if (!this.items.has(key) && this.items.size >= EPHEMERAL_MAX_ITEMS) {
      this.evictExpired();
      // 还是满的：没有可淘汰的条目（全都还没到期），只能拒绝写入。
      if (this.items.size >= EPHEMERAL_MAX_ITEMS) return false;
    }
    this.items.set(key, {
      value,
      expiresAt: ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : 0,
    });
    return true;
  }

  async del(key: string) {
    this.items.delete(key);
  }

  async scan(prefix: string) {
    const keys: string[] = [];
    for (const key of this.items.keys()) {
      if (key.startsWith(prefix)) keys.push(key);
    }
    return keys;
  }

  /**
   * 淘汰过期条目，过期时间早的先走。返回淘汰掉的条数。
   *
   * 过期时间为 0 的条目是「不过期」（TTL 传 0 的调用），它们不参与淘汰 ——
   * 淘汰掉就等于把调用方要留的数据弄没了。
   */
  private evictExpired(now = Date.now()) {
    const expired = [...this.items.entries()]
      .filter(([, item]) => item.expiresAt > 0 && now > item.expiresAt)
      .sort((a, b) => a[1].expiresAt - b[1].expiresAt);
    let removed = 0;
    for (const [key] of expired) {
      if (this.items.size < EPHEMERAL_MAX_ITEMS) break;
      this.items.delete(key);
      removed += 1;
    }
    return removed;
  }

  private gc() {
    const now = Date.now();
    for (const [key, item] of this.items) {
      if (item.expiresAt > 0 && now > item.expiresAt) this.items.delete(key);
    }
  }

  /** 供测试用：清空整表。 */
  clear() {
    this.items.clear();
  }
}

export const ephemeral = new MemoryStore();
