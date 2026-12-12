import {
  MessageSquare, Eye, EyeOff, FileText, Folder, Settings as SettingsIcon,
  Search, Pencil, Plus, Trash2, ChevronUp, ChevronDown, Save, Loader2, X,
} from 'lucide-react';

import { useEffect, useState } from 'react';
import { useNavigate } from '@/lib/router';
import { postsApi, optionsApi } from '@/lib/api';
import toast from 'react-hot-toast';
import {
  Button, Input, Label, Badge, Pagination, ConfirmDialog, Card, Checkbox,
  EmptyState, LoadingState,
  Table, TableHeader, TableBody, TableRow, TableHead, TableCell,
  Dialog, DialogContent, DialogHeader, DialogTitle,
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from '@/components/ui/shadcn';
import { RowAction, RowActionGroup } from '@/components/ui/row-actions';
import { cn, formatDate } from '@/lib/utils';
import { usePostsToolbar } from '@/layouts/PostsLayout';
import { usePageBadge } from '@/layouts/DashboardLayout';
import { useI18n } from '@/lib/i18n';
import { invalidateSiteOptions, loadSiteOptions, postUrlOf } from '@/lib/site';

// Mirrors app/web/lib/permalink.ts. Kept inline so the admin SPA can
// render a preview without reaching into the app/web tree.
const PERMALINK_PRESETS: { key: string; label: string; template: string; example: string }[] = [
  { key: 'default',     label: '保留 /posts 前缀',      template: '/posts/%postname%',                  example: '/posts/my-article' },
  { key: 'plain',       label: '纯 slug（无前缀）',     template: '/%postname%',                        example: '/my-article' },
  { key: 'date',        label: '年 / 月 / slug',         template: '/%year%/%month%/%postname%',         example: '/2026/04/my-article' },
  { key: 'date_day',    label: '年 / 月 / 日 / slug',    template: '/%year%/%month%/%day%/%postname%',   example: '/2026/04/24/my-article' },
  { key: 'category',    label: '分类 / slug',            template: '/%category%/%postname%',             example: '/tech/my-article' },
  // %display_id% 是「文章的对外编号」—— 一经分配就固定，新文章接着往下编，
  // 已发布文章的链接永远不会被顶掉。推荐用这个做 /archives/29 这种链接。
  { key: 'display_id',  label: 'archives / 固定编号',    template: '/archives/%display_id%',             example: '/archives/29' },
  // %post_id% 是 db 主键 raw —— 兼容老链接，可能有 gap。
  { key: 'id',          label: 'archives / 数据库 id',   template: '/archives/%post_id%',                example: '/archives/42' },
];

const statusBadge: Record<string, string> = {
  publish: 'border-transparent bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  draft: 'border-transparent bg-muted text-muted-foreground',
  private: 'border-transparent bg-amber-500/15 text-amber-600 dark:text-amber-400',
  pending: 'border-transparent bg-amber-500/15 text-amber-600 dark:text-amber-400',
};

export default function PostsPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { setPageBadge } = usePageBadge();
  const [posts, setPosts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [taxonomyFilter, setTaxonomyFilter] = useState<{ type: 'category' | 'tag'; id: number; name: string } | null>(null);
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [, setDeleting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [perPage, setPerPage] = useState(20);
  const [orderDir, setOrderDir] = useState<'desc' | 'asc'>('desc');
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);

  // Settings popup — holds the postlist-specific options the user
  // edits here (moved out of the global Settings page so they live
  // next to the posts they affect).
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [postsPerPage, setPostsPerPage] = useState(10);
  const [permalinkStructure, setPermalinkStructure] = useState('/posts/%postname%');

  const { setToolbar } = usePostsToolbar();

  const statusLabel = (value: string) => {
    const labels: Record<string, string> = {
      publish: t('admin.status.published', '已发布'),
      draft: t('admin.status.draft', '草稿'),
      private: t('admin.status.private', '私密'),
      pending: t('admin.status.pendingReview', '待审核'),
    };
    return labels[value] || value;
  };

  useEffect(() => { fetchPosts(); }, [page, status, perPage, orderDir, taxonomyFilter]);

  // 列表总数统一放在 header badge（五个列表页同一落位），表格页脚只留
  // 每页条数 + 翻页。
  useEffect(() => {
    setPageBadge(<span>{t('admin.posts.totalPosts', '共 {total} 篇文章', { total })}</span>);
    return () => setPageBadge(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [total, t]);

  // Hydrate the settings popup the first time it opens — cheap enough
  // to re-fetch each open so stale admin tabs can't save over newer
  // values.
  const openSettings = async () => {
    try {
      const r: any = await optionsApi.list();
      const opts = r.data || r || {};
      setPostsPerPage(Number(opts.posts_per_page) || 10);
      setPermalinkStructure((opts.permalink_structure || '/posts/%postname%').toString());
    } catch { /* fall back to defaults above */ }
    setSettingsOpen(true);
  };

  const saveSettings = async () => {
    const hasPostLocator = ['%postname%', '%display_id%', '%post_id%'].some(token => permalinkStructure.includes(token));
    if (!hasPostLocator) {
      toast.error(t('admin.posts.toast.invalidPermalink', '固定连接必须包含 %postname%、%display_id% 或 %post_id%，否则无法定位文章'));
      return;
    }
    setSettingsSaving(true);
    try {
      await optionsApi.updateMany({
        posts_per_page: postsPerPage,
        permalink_structure: permalinkStructure,
      });
      invalidateSiteOptions();
      await loadSiteOptions();
      toast.success(t('admin.settings.toast.saved', '设置已保存'));
      setSettingsOpen(false);
    } catch { toast.error(t('admin.settings.toast.saveFailed', '保存失败')); }
    finally { setSettingsSaving(false); }
  };

  const fetchPosts = async () => {
    setLoading(true);
    try {
      setSelected(new Set());
      const response: any = await postsApi.list({
        page, limit: perPage,
        status: status || undefined,
        search: search || undefined,
        category_id: taxonomyFilter?.type === 'category' ? taxonomyFilter.id : undefined,
        tag_id: taxonomyFilter?.type === 'tag' ? taxonomyFilter.id : undefined,
        // 按编号排：编号就是发布顺序序号，编号顺序与时间顺序始终一致。
        order_by: 'display_id', order: orderDir,
      } as any);
      setPosts(response.data?.posts || response.data || []);
      setTotal(response.meta?.total || 0);
      setTotalPages(response.meta?.total_pages || 1);
    } catch { toast.error(t('admin.posts.toast.fetchFailed', '获取文章列表失败')); }
    finally { setLoading(false); }
  };

  const handleDelete = async () => {
    if (!deleteId) return;
    setDeleting(true);
    try { await postsApi.delete(deleteId); toast.success(t('admin.common.deleteSuccess', '删除成功')); fetchPosts(); }
    catch { toast.error(t('admin.common.deleteFailed', '删除失败')); }
    finally { setDeleting(false); setDeleteId(null); }
  };

  // 批量操作条：直接按钮触发（与 Comments 同一种交互），不再走
  // 「下拉选动作 + 执行」两步。
  const runBatchStatus = async (next: 'draft' | 'private' | 'publish') => {
    const ids = Array.from(selected);
    if (ids.length === 0) return;
    try {
      for (const id of ids) await postsApi.update(id, { status: next });
      toast.success(t('admin.posts.toast.batchMoved', '已将 {count} 篇文章移至{target}', {
        count: ids.length,
        target: next === 'draft' ? t('admin.posts.target.drafts', '草稿箱') : statusLabel(next),
      }));
      fetchPosts();
    } catch { toast.error(t('admin.posts.toast.batchActionFailed', '批量操作失败')); }
  };

  const handleBatchDelete = async () => {
    const ids = Array.from(selected);
    if (ids.length === 0) return;
    try {
      for (const id of ids) await postsApi.delete(id);
      toast.success(t('admin.posts.toast.batchDeleted', '已删除 {count} 篇文章', { count: ids.length }));
      setSelected(new Set());
      setConfirmBatchDelete(false);
      fetchPosts();
    } catch { toast.error(t('admin.posts.toast.batchDeleteFailed', '批量删除失败')); }
  };

  const toggleSelect = (id: number) => {
    const s = new Set(selected);
    s.has(id) ? s.delete(id) : s.add(id);
    setSelected(s);
  };
  const toggleAll = () => {
    if (selected.size === posts.length) setSelected(new Set());
    else setSelected(new Set(posts.map((p: any) => p.id)));
  };

  const togglePostStatus = async (row: any) => {
    const newStatus = row.status === 'draft' ? 'publish' : 'draft';
    try { await postsApi.update(row.id, { status: newStatus }); toast.success(newStatus === 'draft' ? t('admin.posts.toast.movedToDrafts', '已移至草稿箱') : t('admin.posts.toast.published', '已发布')); fetchPosts(); }
    catch (err: any) { toast.error(err?.response?.data?.error?.message || err?.response?.data?.message || err?.message || t('admin.common.operationFailed', '操作失败')); }
  };

  const togglePostPrivate = async (row: any) => {
    const newStatus = row.status === 'private' ? 'publish' : 'private';
    try { await postsApi.update(row.id, { status: newStatus }); toast.success(newStatus === 'private' ? t('admin.posts.toast.setPrivate', '已设为私密') : t('admin.posts.toast.published', '已发布')); fetchPosts(); }
    catch { toast.error(t('admin.common.operationFailed', '操作失败')); }
  };

  useEffect(() => {
    setToolbar(
      <>
        {/* 状态筛选 */}
        <div className="flex gap-1">
          {([
            { key: '', label: t('admin.menus.all', '全部') },
            { key: 'publish', label: statusLabel('publish') },
            { key: 'draft', label: statusLabel('draft') },
            { key: 'private', label: statusLabel('private') },
          ] as const).map(s => (
            <Button key={s.key} size="sm" variant={status === s.key ? 'default' : 'outline'} onClick={() => { setStatus(s.key); setPage(1); }}>
              {s.label}
            </Button>
          ))}
        </div>
        {taxonomyFilter && (
          <Button
            size="sm"
            variant="outline"
            title={t('admin.posts.clearTaxonomyFilter', '清除筛选')}
            onClick={() => { setTaxonomyFilter(null); setPage(1); }}
          >
            {taxonomyFilter.type === 'category'
              ? t('common.categories', '分类')
              : t('admin.posts.columns.keywords', '关键词')}
            ：{taxonomyFilter.name}
            <X className="size-3.5" />
          </Button>
        )}
        {/* 主操作（新建）实心，次要操作 outline —— 五个列表页同一套强调级 */}
        <Button size="icon" title={t('admin.posts.newPost', '新建文章')} aria-label={t('admin.posts.newPost', '新建文章')} onClick={() => navigate('/posts/create')}>
          <Plus />
        </Button>
        {/* 文章设置移到新建文章之后、搜索框之前 —— 与新建动作贴近，
            搜索区单独成组（只剩 Input + 搜索按钮）。 */}
        <Button variant="outline" size="icon" title={t('admin.posts.settingsTitle', '文章设置')} onClick={openSettings}>
          <SettingsIcon />
        </Button>

        {/* 搜索框 */}
        <div className="flex items-center gap-1.5">
          <Input placeholder={t("admin.posts.searchPlaceholder", "检索标题 / 摘要 / 正文")} value={search} onChange={(e: any) => setSearch(e.target.value)} onKeyDown={(e: any) => e.key === "Enter" && (setPage(1), fetchPosts())} className="w-56 max-md:w-40" />
          <Button variant="outline" size="icon" title={t('common.search', '搜索')} onClick={() => { setPage(1); fetchPosts(); }}>
            <Search />
          </Button>
        </div>
      </>
    );
    return () => setToolbar(null);
  }, [search, status, taxonomyFilter, t]);

  return (
    <div>
      <Card className="overflow-x-auto md:overflow-hidden">
        {/* 批量操作条：贴在表格上沿，选中才出现（Posts / Comments 同一形态） */}
        {selected.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-border bg-muted px-4 py-2">
            <span className="text-xs text-muted-foreground">{t('admin.posts.selectedCount', '已选 {count} 项', { count: selected.size })}</span>
            <Button size="sm" variant="outline" onClick={() => runBatchStatus('draft')}>
              <FileText /> {t('admin.posts.batchMoveDraft', '移到草稿箱')}
            </Button>
            <Button size="sm" variant="outline" onClick={() => runBatchStatus('private')}>
              <EyeOff /> {t('admin.posts.batchMovePrivate', '移到私密')}
            </Button>
            <Button size="sm" variant="outline" onClick={() => runBatchStatus('publish')}>
              <Eye /> {t('admin.posts.batchSetPublished', '设为已发布')}
            </Button>
            <Button size="sm" variant="destructive" onClick={() => setConfirmBatchDelete(true)}>
              <Trash2 /> {t('admin.common.delete', '删除')}
            </Button>
            <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setSelected(new Set())}>
              {t('admin.posts.cancelSelection', '取消选择')}
            </Button>
          </div>
        )}

        <div className="max-md:overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">
                <Checkbox checked={posts.length > 0 && selected.size === posts.length} onChange={toggleAll} className="align-middle" />
              </TableHead>
              <TableHead className="w-18">
                <button type="button" onClick={() => setOrderDir(d => d === 'desc' ? 'asc' : 'desc')} className="inline-flex select-none items-center gap-1">
                  {t('admin.posts.columns.number', '编号')}
                  <span className="inline-flex flex-col leading-none text-muted-foreground">
                    <ChevronUp className={cn('-mb-0.5 size-3', orderDir === 'asc' ? 'opacity-100' : 'opacity-30')} />
                    <ChevronDown className={cn('size-3', orderDir === 'desc' ? 'opacity-100' : 'opacity-30')} />
                  </span>
                </button>
              </TableHead>
              <TableHead>{t('admin.posts.columns.title', '标题')}</TableHead>
              <TableHead className="w-28">{t('common.categories', '分类')}</TableHead>
              <TableHead>{t('admin.posts.columns.keywords', '关键词')}</TableHead>
              <TableHead className="w-40">{t('admin.posts.columns.time', '时间')}</TableHead>
              <TableHead className="w-25">{t('admin.posts.columns.viewsComments', '浏览/评论')}</TableHead>
              <TableHead className="w-24 whitespace-nowrap">{t('admin.posts.columns.status', '状态')}</TableHead>
              <TableHead className="w-40 text-right">{t('admin.common.actions', '操作')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={9} className="p-0">
                  <LoadingState label={t('common.loading', '加载中…')} />
                </TableCell>
              </TableRow>
            ) : posts.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={9} className="p-0">
                  <EmptyState title={t('admin.posts.empty', '暂无文章')} />
                </TableCell>
              </TableRow>
            ) : (
              posts.map((row: any) => {
                const cat = row.categories?.[0];
                const tags = row.tags || [];
                // Drafts show when they were started; everything else shows the
                // publish date (falling back to created_at for legacy rows that
                // never got a published_at populated).
                const ts = row.status === 'draft' ? row.created_at : (row.published_at || row.created_at);
                return (
                  <TableRow key={row.id}>
                    <TableCell>
                      <Checkbox checked={selected.has(row.id)} onChange={() => toggleSelect(row.id)} className="align-middle" />
                    </TableCell>
                    <TableCell>
                      <span className="text-2xs text-muted-foreground" title={t('admin.posts.internalId', '内部 ID: {id}', { id: row.id })}>
                        {row.status === 'publish' && row.display_id > 0 ? row.display_id : '-'}
                      </span>
                    </TableCell>
                    <TableCell>
                      {/* 标题即「查看文章」入口，所以操作栏不再单列预览按钮。
                          max-width keeps long titles from blowing up the auto-layout
                          table; ellipsis still kicks in past ~440px. */}
                      <a
                        href={postUrlOf(row)}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={t('admin.common.preview', '预览')}
                        className="block min-w-0 max-w-110 truncate text-xs-plus font-medium text-foreground no-underline hover:text-primary"
                      >
                        {row.title}
                      </a>
                    </TableCell>
                    <TableCell>
                      {!cat ? (
                        <span className="text-2xs text-muted-foreground">-</span>
                      ) : (
                        <button
                          type="button"
                          title={t('admin.posts.filterCategory', '查看此分类文章')}
                          onClick={() => { setTaxonomyFilter({ type: 'category', id: Number(cat.id), name: String(cat.name) }); setPage(1); }}
                          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:text-primary"
                        >
                          {cat.icon ? <i className={cn(cat.icon, 'shrink-0 text-xs-plus text-primary')} /> : <Folder className="size-3.5 shrink-0 text-primary" />}
                          <span className="truncate">{cat.name}</span>
                        </button>
                      )}
                    </TableCell>
                    <TableCell>
                      {!tags.length ? (
                        <span className="text-2xs text-muted-foreground">-</span>
                      ) : (
                        // No wrap — the column is in an auto-layout table and grows to
                        // fit however many tags this post has.
                        <div className="inline-flex flex-nowrap items-center gap-1 whitespace-nowrap">
                          {tags.map((tag: any) => (
                            <button
                              key={tag.id}
                              type="button"
                              title={t('admin.posts.filterTag', '查看此关键词文章')}
                              onClick={() => { setTaxonomyFilter({ type: 'tag', id: Number(tag.id), name: String(tag.name) }); setPage(1); }}
                              className="inline-block shrink-0 whitespace-nowrap border border-border bg-muted px-2 py-px text-2xs leading-relaxed text-muted-foreground transition-colors hover:border-primary/50 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
                            >
                              {tag.name}
                            </button>
                          ))}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <span className="text-xs text-muted-foreground">{formatDate(ts)}</span>
                    </TableCell>
                    <TableCell>
                      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <span className="inline-flex items-center gap-0.5"><Eye className="size-4" />{row.view_count || 0}</span>
                        <span className="inline-flex items-center gap-0.5"><MessageSquare className="size-4" />{row.comment_count || 0}</span>
                      </span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Badge className={cn('whitespace-nowrap', statusBadge[row.status])}>{statusLabel(row.status)}</Badge>
                    </TableCell>
                    <TableCell>
                      <RowActionGroup>
                        <RowAction icon={Pencil} title={t('admin.common.edit', '编辑')} onClick={() => navigate(`/posts/edit/${row.id}`)} />
                        <RowAction
                          icon={FileText}
                          active={row.status === 'draft'}
                          title={row.status === 'draft' ? t('admin.posts.action.publishDraft', '取消草稿（发布）') : t('admin.posts.action.moveToDrafts', '移至草稿箱')}
                          onClick={() => togglePostStatus(row)}
                        />
                        <RowAction
                          icon={EyeOff}
                          tone="warning"
                          active={row.status === 'private'}
                          title={row.status === 'private' ? t('admin.posts.action.publishPrivate', '取消私密（发布）') : t('admin.posts.action.setPrivate', '设为私密')}
                          onClick={() => togglePostPrivate(row)}
                        />
                        <RowAction icon={Trash2} tone="danger" title={t('admin.common.delete', '删除')} onClick={() => setDeleteId(row.id)} />
                      </RowActionGroup>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
        </div>

        {/* 表格页脚：每页条数在左、翻页在右（Posts / Comments 同一落位） */}
        <div className="flex items-center justify-between border-t border-border px-4 py-2">
          <Select value={perPage} onValueChange={(v) => { setPerPage(Number(v)); setPage(1); }}>
            <SelectTrigger className="h-8 w-27.5 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={10}>{t('admin.posts.perPage', '{count} 条/页', { count: 10 })}</SelectItem>
              <SelectItem value={20}>{t('admin.posts.perPage', '{count} 条/页', { count: 20 })}</SelectItem>
              <SelectItem value={50}>{t('admin.posts.perPage', '{count} 条/页', { count: 50 })}</SelectItem>
              <SelectItem value={100}>{t('admin.posts.perPage', '{count} 条/页', { count: 100 })}</SelectItem>
            </SelectContent>
          </Select>
          <Pagination currentPage={page} totalPages={totalPages} onPageChange={setPage} />
        </div>
      </Card>

      <ConfirmDialog
        open={!!deleteId}
        onOpenChange={(o) => !o && setDeleteId(null)}
        onConfirm={handleDelete}
        title={t('admin.posts.confirmDeleteTitle', '确认删除')}
        message={t('admin.posts.confirmDeleteMessage', '删除后无法恢复，是否确认？')}
        confirmText={t('admin.common.delete', '删除')}
      />
      <ConfirmDialog
        open={confirmBatchDelete}
        onOpenChange={(o) => !o && setConfirmBatchDelete(false)}
        onConfirm={handleBatchDelete}
        title={t('admin.posts.confirmDeleteTitle', '确认删除')}
        message={t('admin.posts.confirmBatchDelete', '确认删除 {count} 篇文章？此操作不可恢复。', { count: selected.size })}
        confirmText={t('admin.common.delete', '删除')}
      />

      <Dialog open={settingsOpen} onOpenChange={(o) => !o && setSettingsOpen(false)}>
        <DialogContent className="max-h-[calc(100vh-32px)] max-w-130 overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('admin.posts.settingsTitle', '文章设置')}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-5">
            {/* 每页文章数 */}
            <div>
              <Label className="mb-1.5 block">{t('admin.posts.postsPerPage', '每页文章数')}</Label>
              <Input type="number" min={1} max={100} value={postsPerPage} onChange={(e: any) => setPostsPerPage(parseInt(e.target.value) || 10)} className="w-35" />
              <p className="mt-1 text-xs text-muted-foreground">{t('admin.posts.postsPerPageHint', '影响首页和分类/标签列表的分页大小')}</p>
            </div>

            {/* 固定连接 */}
            <div>
              <Label className="mb-2 block">{t('admin.posts.permalink', '固定连接')}</Label>
              <div className="flex flex-col gap-1.5">
                {PERMALINK_PRESETS.map(p => (
                  <label key={p.key} className={cn('flex cursor-pointer items-center gap-2.5 rounded-md border border-border px-2.5 py-2', permalinkStructure === p.template ? 'bg-muted' : 'bg-transparent')}>
                    <input
                      type="radio"
                      name="permalink"
                      checked={permalinkStructure === p.template}
                      onChange={() => setPermalinkStructure(p.template)}
                      className="accent-primary"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs-plus text-foreground">{t(`admin.posts.permalinkPreset.${p.key}`, p.label)}</div>
                      <code className="text-2xs text-muted-foreground">{p.template}</code>
                      <span className="ml-2 text-2xs text-muted-foreground">→ {p.example}</span>
                    </div>
                  </label>
                ))}
                {/* 自定义 */}
                <label className={cn('flex cursor-pointer items-start gap-2.5 rounded-md border border-border px-2.5 py-2', PERMALINK_PRESETS.every(p => p.template !== permalinkStructure) ? 'bg-muted' : 'bg-transparent')}>
                  <input
                    type="radio"
                    name="permalink"
                    checked={PERMALINK_PRESETS.every(p => p.template !== permalinkStructure)}
                    onChange={() => { if (PERMALINK_PRESETS.some(p => p.template === permalinkStructure)) setPermalinkStructure('/custom/%postname%'); }}
                    className="mt-0.5 accent-primary"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 text-xs-plus text-foreground">{t('admin.posts.permalinkCustom', '自定义')}</div>
                    <Input
                      value={permalinkStructure}
                      onChange={(e: any) => setPermalinkStructure(e.target.value)}
                      placeholder="/posts/%postname%"
                      className="w-full font-mono text-xs"
                    />
                    <p className="mt-1 text-2xs text-muted-foreground">
                      {t('admin.posts.permalinkPlaceholdersPrefix', '可用占位符：')}<code>%postname%</code>{t('admin.posts.placeholder.slug', '（slug）')}、<code>%display_id%</code>{t('admin.posts.placeholder.displayId', '（发布序号，推荐）')}、<code>%post_id%</code>{t('admin.posts.placeholder.postId', '（数据库 ID）')}、<code>%year%</code>、<code>%month%</code>、<code>%day%</code>、<code>%category%</code>
                    </p>
                  </div>
                </label>
              </div>
              <p className="mt-2 text-2xs leading-normal text-muted-foreground">
                {t('admin.posts.permalinkRedirectHintPrefix', '旧的')} <code>/posts/slug</code> {t('admin.posts.permalinkRedirectHintSuffix', '链接会 308 重定向到新格式，老书签不会坏。')}
              </p>
            </div>

            <div className="flex justify-end gap-2 border-t border-border pt-3.5">
              <Button variant="outline" onClick={() => setSettingsOpen(false)} disabled={settingsSaving}>{t('admin.common.cancel', '取消')}</Button>
              <Button onClick={saveSettings} disabled={settingsSaving}>
                {settingsSaving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
                {t('admin.common.save', '保存')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
