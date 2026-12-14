import { table } from '../config';
import { exec, nowUnix, one } from './helpers';

/**
 * 选项值的进程内缓存。
 *
 * 问题：optionValue 每次调用都查一次库，而它被调用的地方非常多 ——
 * 每次页面渲染要读十几个选项（站点名、时区、SEO 描述、社交账号、
 * 主题配置……），每次写路径也要读几个。一个页面渲染就是几十次查库，
 * 全是同样的几行数据。
 *
 * 缓存 TTL 给 30 秒：选项是低频变更的配置（站长在后台改一次），
 * 30 秒的延迟完全无感，但能把绝大多数重复查库消掉。
 *
 * **写操作会同步失效缓存**（saveOption 里），所以后台改完设置立刻生效，
 * 不需要等 TTL。绕过 saveOption 的直接 SQL 改动（运维手工执行）最多延迟 30 秒。
 *
 * 缓存的是**查到的值**，包括「查到了但值是空串」与「表里没这一行」两种情况
 * （后者缓存 fallback）—— 否则查不到的选项每次都会真的去查一次库。
 */
const OPTION_CACHE_TTL_MS = 30_000;
const OPTION_CACHE_MAX = 500;

type CacheEntry = { value: string; expiresAt: number };

const cache = new Map<string, CacheEntry>();

function cacheGet(name: string): string | undefined {
  const hit = cache.get(name);
  if (!hit) return undefined;
  if (hit.expiresAt <= Date.now()) {
    cache.delete(name);
    return undefined;
  }
  return hit.value;
}

function cacheSet(name: string, value: string) {
  if (cache.size >= OPTION_CACHE_MAX) {
    // Map 按插入顺序迭代，最早的先淘汰。
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(name, { value, expiresAt: Date.now() + OPTION_CACHE_TTL_MS });
}

/**
 * 让某个选项的缓存立刻失效。
 *
 * 除了 saveOption 之外，任何直接写 options 表的路径都要调它 ——
 * 绕过它的话，后台改完设置最多要等 30 秒才生效。
 */
export function invalidateOptionCache(name: string) {
  cache.delete(name);
}

export async function optionValue(name: string, fallback = '') {
  const cached = cacheGet(name);
  if (cached !== undefined) return cached;
  const row = await one<{ value: string }>(`select value from ${table('options')} where name = $1`, [name]).catch(() => null);
  const value = row?.value ?? fallback;
  cacheSet(name, value);
  return value;
}

export async function saveOption(name: string, value: string) {
  const now = nowUnix();
  await exec(
    `insert into ${table('options')} (name, value, created_at, updated_at)
     values ($1, $2, $3, $3)
     on conflict (name) do update set value = $2, updated_at = $3`,
    // 参数个数必须跟占位符对上：这条 SQL 只用到 $1..$3。多传一个值，
    // PostgreSQL 在解析阶段就会报「could not determine data type of
    // parameter $4」—— 多出来的那个参数没有任何上下文可推断类型。
    [name, value, now],
  );
  // 写完立刻失效：后台改设置要马上生效，不能等 TTL。
  cache.delete(name);
}
