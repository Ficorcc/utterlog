import { useEffect, useState, useCallback } from 'react';
import CommentAvatar from '@/components/CommentAvatar';
import { momentCommentsApi } from '@/lib/api';
import toast from 'react-hot-toast';
import { Trash2, Search, MessageCircle, Check, Pencil, MessageSquare, Ban, Save } from 'lucide-react';
import {
  Button, Input, Label, Textarea, Card, Pagination, ConfirmDialog,
  EmptyState, LoadingState,
  Table, TableHeader, TableBody, TableRow, TableHead, TableCell,
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/shadcn';
import { RowAction, RowActionGroup } from '@/components/ui/row-actions';
import { cn, formatDate } from '@/lib/utils';
import { useI18n } from '@/lib/i18n';


// 说说评论管理：数据在独立的 ul_moment_comments 表（与文章评论分离），
// 参照「全部评论」的列表形态实现 —— 状态分栏、搜索、分页、
// 通过 / 编辑 / 回复 / 标记垃圾 / 删除。
//
// 状态与文章评论同一套：pending 待审 / approved 已通过 / spam 垃圾 / trash 回收站。
// 前台的说说列表只取 approved，所以「通过」一按，卡片上的评论数立刻 +1。

const STATUS_META: Record<string, { label: string; className: string }> = {
  pending: { label: '待审核', className: 'border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400' },
  approved: { label: '已通过', className: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' },
  spam: { label: '垃圾', className: 'border-orange-500/40 bg-orange-500/10 text-orange-600 dark:text-orange-400' },
  trash: { label: '回收站', className: 'border-border bg-muted text-muted-foreground' },
};

export default function MomentComments() {
  const { t } = useI18n();
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [replyId, setReplyId] = useState<number | null>(null);
  const [replyContent, setReplyContent] = useState('');
  const [replying, setReplying] = useState(false);
  const [editComment, setEditComment] = useState<any>(null);

  const fetchList = useCallback(async () => {
    setLoading(true);
    try {
      const r: any = await momentCommentsApi.list({ page, per_page: 20, search, status });
      const d = r.data || r;
      setRows(d.data || []);
      setTotalPages(Math.max(1, Number(d.meta?.total_pages) || 1));
      setTotal(Number(d.meta?.total) || 0);
    } catch {
      toast.error('获取说说评论失败');
    } finally {
      setLoading(false);
    }
  }, [page, search, status]);

  useEffect(() => { fetchList(); }, [fetchList]);

  // 状态变了，这条评论就不再属于当前分栏 —— 从列表里拿掉。
  const removeFromList = (id: number) => {
    setRows((prev) => prev.filter((r) => Number(r.id) !== id));
    setTotal((prev) => Math.max(prev - 1, 0));
  };

  const handleStatusChange = async (id: number, next: string) => {
    try {
      await momentCommentsApi.update(id, { status: next });
      removeFromList(id);
      toast.success(next === 'approved' ? '已通过' : next === 'spam' ? '已标记为垃圾' : '已移至回收站');
    } catch {
      toast.error('操作失败');
    }
  };

  const handleDelete = async () => {
    if (deleteId == null) return;
    const row = rows.find((r) => Number(r.id) === deleteId);
    const permanent = row?.status === 'trash';
    try {
      if (permanent) {
        await momentCommentsApi.delete(deleteId);
        toast.success('已永久删除');
      } else {
        await momentCommentsApi.update(deleteId, { status: 'trash' });
        toast.success('已移至回收站');
      }
      removeFromList(deleteId);
      setDeleteId(null);
    } catch {
      toast.error('删除失败');
    }
  };

  const handleReply = async () => {
    if (!replyId || !replyContent.trim()) return;
    setReplying(true);
    try {
      const res: any = await momentCommentsApi.reply(replyId, replyContent);
      const d = res?.data ?? res;
      // 邮件通知的结果一并说清楚 —— 光提示「回复成功」，对方到底收没收到无从判断
      if (d?.notified) {
        toast.success(`回复成功，已邮件通知 ${d.notifiedTo || ''}`);
      } else if (d?.notifyReason) {
        toast.success(`回复成功，未发送通知：${d.notifyReason}`);
      } else {
        toast.success('回复成功');
      }
      setReplyId(null);
      setReplyContent('');
      // 回复会新增一条评论，列表重新拉一次
      fetchList();
    } catch {
      toast.error('回复失败');
    } finally {
      setReplying(false);
    }
  };

  const handleEditSave = async () => {
    if (!editComment) return;
    try {
      await momentCommentsApi.update(editComment.id, {
        author_name: editComment.author_name,
        author_email: editComment.author_email,
        author_url: editComment.author_url,
        content: editComment.content,
      });
      toast.success('评论已更新');
      setEditComment(null);
      fetchList();
    } catch {
      toast.error('更新失败');
    }
  };

  const statusTabs = [
    { key: '', label: '全部' },
    { key: 'pending', label: '待审核' },
    { key: 'approved', label: '已通过' },
    { key: 'spam', label: '垃圾' },
    { key: 'trash', label: '回收站' },
  ];

  return (
    <>
      {/* 状态分栏：与「全部评论」同一套页签形态 */}
      <div className="mb-4 flex flex-wrap items-center gap-1.5">
        {statusTabs.map((s) => (
          <Button
            key={s.key}
            size="sm"
            variant={status === s.key ? 'default' : 'outline'}
            onClick={() => { setSearch(''); setSearchInput(''); setStatus(s.key); setPage(1); }}
          >
            {s.label}
          </Button>
        ))}
      </div>

      <Card className="overflow-x-auto md:overflow-hidden p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 md:px-5">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <MessageCircle className="size-4 text-primary" />
            说说评论
            <span className="text-xs font-normal text-muted-foreground">共 {total} 条</span>
          </div>
          <div className="flex w-full max-w-72 items-center gap-2 md:w-auto">
            <Input
              value={searchInput}
              onChange={(e: any) => setSearchInput(e.target.value)}
              onKeyDown={(e: any) => {
                if (e.key === 'Enter') { setPage(1); setSearch(searchInput.trim()); }
              }}
              placeholder="搜索评论者 / 内容 / 邮箱"
              className="h-8"
            />
            <Button size="sm" variant="outline" onClick={() => { setPage(1); setSearch(searchInput.trim()); }}>
              <Search className="size-3.5" />
            </Button>
          </div>
        </div>

        <Table style={{ minWidth: 820 }}>
          <TableHeader>
            <TableRow>
              <TableHead className="w-44">评论者</TableHead>
              <TableHead>评论内容</TableHead>
              <TableHead className="w-56">所属说说</TableHead>
              <TableHead className="w-20">状态</TableHead>
              <TableHead className="w-32">时间</TableHead>
              <TableHead className="w-16 text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading && rows.length === 0 ? (
              <TableRow><TableCell colSpan={6} className="p-0"><LoadingState label={t('common.loading', '加载中…')} /></TableCell></TableRow>
            ) : rows.length === 0 ? (
              <TableRow><TableCell colSpan={6} className="p-0"><EmptyState icon={<MessageCircle />} title="暂无说说评论" /></TableCell></TableRow>
            ) : rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell>
                  <div className="flex items-center gap-2">
                    <CommentAvatar
                      name={row.author_name}
                      candidates={row.avatar_candidates}
                      size={24}
                      alt=""
                      className="shrink-0 rounded-full"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs-plus font-medium">{row.author_name}</span>
                        {row.is_admin && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-primary px-1 py-px text-2xs font-semibold text-primary-foreground">
                            博主
                          </span>
                        )}
                      </div>
                      {row.author_email && <div className="truncate text-2xs text-muted-foreground">{row.author_email}</div>}
                    </div>
                  </div>
                </TableCell>
                <TableCell>
                  <p className="line-clamp-2 max-w-md whitespace-pre-wrap text-xs-plus leading-relaxed">{row.content}</p>
                </TableCell>
                <TableCell>
                  <p className="line-clamp-2 text-xs text-muted-foreground">{row.moment_content || '（说说已删除）'}</p>
                </TableCell>
                <TableCell>
                  {(() => {
                    const meta = STATUS_META[String(row.status || 'pending')] ?? STATUS_META.pending!;
                    return (
                      <span className={cn('inline-flex items-center border px-2 py-0.5 text-2xs font-semibold', meta.className)}>
                        {meta.label}
                      </span>
                    );
                  })()}
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">{formatDate(row.created_at)}</TableCell>
                <TableCell>
                  <RowActionGroup>
                    {row.status === 'pending' && (
                      <>
                        <RowAction
                          icon={Check}
                          tone="success"
                          title={t('admin.comments.approve', '通过')}
                          onClick={() => handleStatusChange(row.id, 'approved')}
                        />
                        <RowAction
                          icon={Pencil}
                          title={t('admin.common.edit', '编辑')}
                          onClick={() => setEditComment({ ...row })}
                        />
                        <RowAction
                          icon={Ban}
                          tone="warning"
                          title={t('admin.comments.moveToSpam', '垃圾箱')}
                          onClick={() => handleStatusChange(row.id, 'spam')}
                        />
                        <RowAction
                          icon={Trash2}
                          tone="danger"
                          title={t('admin.common.delete', '删除')}
                          onClick={() => setDeleteId(Number(row.id))}
                        />
                      </>
                    )}
                    {row.status === 'approved' && (
                      <>
                        <RowAction
                          icon={Pencil}
                          title={t('admin.common.edit', '编辑')}
                          onClick={() => setEditComment({ ...row })}
                        />
                        <RowAction
                          icon={MessageSquare}
                          title={t('admin.comments.reply', '回复')}
                          onClick={() => { setReplyId(Number(row.id)); setReplyContent(''); }}
                        />
                        <RowAction
                          icon={Ban}
                          tone="warning"
                          title={t('admin.comments.markSpam', '标记垃圾')}
                          onClick={() => handleStatusChange(row.id, 'spam')}
                        />
                        <RowAction
                          icon={Trash2}
                          tone="danger"
                          title={t('admin.common.delete', '删除')}
                          onClick={() => setDeleteId(Number(row.id))}
                        />
                      </>
                    )}
                    {row.status === 'spam' && (
                      <>
                        <RowAction
                          icon={Check}
                          tone="success"
                          title={t('admin.comments.restoreApproved', '恢复通过')}
                          onClick={() => handleStatusChange(row.id, 'approved')}
                        />
                        <RowAction
                          icon={Pencil}
                          title={t('admin.common.edit', '编辑')}
                          onClick={() => setEditComment({ ...row })}
                        />
                        <RowAction
                          icon={Trash2}
                          tone="danger"
                          title={t('admin.comments.permanentDelete', '永久删除')}
                          onClick={() => setDeleteId(Number(row.id))}
                        />
                      </>
                    )}
                    {row.status === 'trash' && (
                      <>
                        <RowAction
                          icon={Check}
                          tone="success"
                          title={t('admin.comments.restore', '恢复')}
                          onClick={() => handleStatusChange(row.id, 'approved')}
                        />
                        <RowAction
                          icon={Pencil}
                          title={t('admin.common.edit', '编辑')}
                          onClick={() => setEditComment({ ...row })}
                        />
                        <RowAction
                          icon={Trash2}
                          tone="danger"
                          title={t('admin.comments.permanentDelete', '永久删除')}
                          onClick={() => setDeleteId(Number(row.id))}
                        />
                      </>
                    )}
                  </RowActionGroup>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>

        {totalPages > 1 && (
          <div className="border-t border-border px-4 py-3">
            <Pagination currentPage={page} totalPages={totalPages} onPageChange={setPage} />
          </div>
        )}
      </Card>

      <ConfirmDialog
        open={deleteId != null}
        onOpenChange={(o) => !o && setDeleteId(null)}
        onConfirm={handleDelete}
        title={rows.find((r) => Number(r.id) === deleteId)?.status === 'trash' ? '永久删除' : '移至回收站'}
        message={rows.find((r) => Number(r.id) === deleteId)?.status === 'trash'
          ? '此操作不可恢复，确认永久删除？'
          : '评论将移至回收站，可在回收站中恢复或彻底删除。'}
      />

      {/* 回复框：说说评论没有嵌套，回复就是新增一条带 @提及的博主评论 */}
      <Dialog open={replyId != null} onOpenChange={(o) => !o && setReplyId(null)}>
        <DialogContent className="max-w-100">
          <DialogHeader>
            <DialogTitle>回复说说评论</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <Textarea
              value={replyContent}
              onChange={(e) => setReplyContent(e.target.value)}
              rows={4}
              placeholder="输入回复内容…（会自动带上 @对方昵称）"
              className="resize-y"
            />
            <DialogFooter>
              <Button variant="outline" onClick={() => setReplyId(null)}>取消</Button>
              <Button onClick={handleReply} disabled={replying}>{replying ? '回复中…' : '回复'}</Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      {/* 编辑框 */}
      <Dialog open={!!editComment} onOpenChange={(o) => !o && setEditComment(null)}>
        <DialogContent className="max-w-100">
          <DialogHeader>
            <DialogTitle>编辑说说评论</DialogTitle>
          </DialogHeader>
          {editComment && (
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <Label className="mb-1 block">昵称</Label>
                  <Input
                    value={editComment.author_name || ''}
                    onChange={(e) => setEditComment({ ...editComment, author_name: e.target.value })}
                  />
                </div>
                <div>
                  <Label className="mb-1 block">邮箱</Label>
                  <Input
                    value={editComment.author_email || ''}
                    onChange={(e) => setEditComment({ ...editComment, author_email: e.target.value })}
                  />
                </div>
              </div>
              <div>
                <Label className="mb-1 block">网址</Label>
                <Input
                  value={editComment.author_url || ''}
                  onChange={(e) => setEditComment({ ...editComment, author_url: e.target.value })}
                />
              </div>
              <div>
                <Label className="mb-1 block">评论内容</Label>
                <Textarea
                  value={editComment.content || ''}
                  onChange={(e) => setEditComment({ ...editComment, content: e.target.value })}
                  rows={5}
                  className="resize-y"
                />
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setEditComment(null)}>取消</Button>
                <Button onClick={handleEditSave}><Save className="size-4" />保存</Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
