import { Pagination } from './shadcn/pagination';
import { cn } from '@/lib/utils';

interface ListPaginationProps {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  /** 附加说明，例如「内置页面只在第一页显示」。 */
  hint?: string;
  className?: string;
}

/**
 * 列表底部的分页条。
 *
 * 总数与当前区间一直显示 —— 列表被服务端分页之后，管理员必须一眼看到
 * 「一共多少条、现在看的是哪一段」，否则和以前「拉不到就是全部」的旧行为
 * 看起来一模一样。翻页按钮只在真的有多页时才出现。
 */
export function ListPagination({ page, pageSize, total, onPageChange, hint, className }: ListPaginationProps) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <div className={cn('mt-4 flex flex-wrap items-center justify-between gap-2', className)}>
      <span className="text-sm text-muted-foreground">
        {total > 0 ? `共 ${total} 条 · 第 ${from}-${to} 条` : '共 0 条'}
        {hint ? ` · ${hint}` : ''}
      </span>
      {totalPages > 1 && (
        <Pagination currentPage={page} totalPages={totalPages} onPageChange={onPageChange} />
      )}
    </div>
  );
}
