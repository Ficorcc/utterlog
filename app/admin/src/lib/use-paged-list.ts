import { useCallback, useEffect, useRef, useState } from 'react';
import { ADMIN_LIST_PAGE_SIZE } from './api';

export interface PagedListState<T> {
  rows: T[];
  /** 服务端返回的总数（不是当前页的条数）。 */
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  loading: boolean;
  error: string | null;
  /** 翻到指定页。 */
  goToPage: (page: number) => void;
  /** 重新拉当前页（增删改之后用）。 */
  reload: () => void;
}

export interface PagedListOptions {
  pageSize?: number;
  /** 依赖变化时回到第一页重新拉（比如搜索词变了）。 */
  deps?: unknown[];
  /** 拉取失败时的回调，页面里一般接 toast.error。 */
  onError?: (error: unknown) => void;
}

/**
 * 服务端分页列表的通用状态。
 *
 * 两件事必须在这里统一处理，页面里各写一遍一定会漏：
 *
 * 1. 加载态。翻页时旧数据不能留在屏幕上，否则用户会以为没翻动。
 * 2. 请求竞态。快速连点页码时，先发的请求可能后到，把新一页的数据覆盖掉。
 *    这里给每次请求发一个递增序号，只有最后一次发起的请求能写回 state。
 */
export function usePagedList<T>(
  fetchPage: (page: number, pageSize: number) => Promise<{ rows: T[]; total: number }>,
  options: PagedListOptions = {},
): PagedListState<T> {
  const { pageSize = ADMIN_LIST_PAGE_SIZE, deps = [], onError } = options;
  const [rows, setRows] = useState<T[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 请求序号：只有最后一次发起的请求能写回 state，过期响应直接丢弃。
  const requestSeq = useRef(0);
  const fetchRef = useRef(fetchPage);
  const onErrorRef = useRef(onError);
  fetchRef.current = fetchPage;
  onErrorRef.current = onError;

  const load = useCallback(async (target: number) => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const result = await fetchRef.current(target, pageSize);
      if (seq !== requestSeq.current) return;
      setRows(result.rows);
      setTotal(result.total);
      setError(null);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setRows([]);
      setTotal(0);
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      onErrorRef.current?.(err);
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [pageSize]);

  useEffect(() => {
    setPage(1);
    void load(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  const goToPage = useCallback((target: number) => {
    setPage(target);
    void load(target);
  }, [load]);

  const reload = useCallback(() => {
    void load(page);
  }, [load, page]);

  return {
    rows,
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    loading,
    error,
    goToPage,
    reload,
  };
}
