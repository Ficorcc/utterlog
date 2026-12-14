import { useEffect, useState } from 'react';
import { tagsApi, readListResult } from '@/lib/api';
import { usePagedList } from '@/lib/use-paged-list';
import toast from 'react-hot-toast';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Plus, Search, X } from 'lucide-react';
import {
  Button, Input, Label, LoadingState, EmptyState, ConfirmDialog,
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/shadcn';
import { RowAction } from '@/components/ui/row-actions';
import { ListPagination } from '@/components/ui';
import { usePostsToolbar } from '@/layouts/PostsLayout';
import { useI18n } from '@/lib/i18n';

const tagSchema = z.object({
  name: z.string().min(1, '名称不能为空'),
  slug: z.string().min(1, 'Slug不能为空'),
  description: z.string().optional(),
});

type TagForm = z.infer<typeof tagSchema>;

export default function TagsPage() {
  const { t } = useI18n();
  const [search, setSearch] = useState('');
  // 检索词分两层：输入框里的 search 是草稿，回车 / 点检索后才成为 keyword，
  // keyword 变了才重新拉数据（服务端本身支持标签检索）。
  const [keyword, setKeyword] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const { register, handleSubmit, reset, formState: { errors } } = useForm<TagForm>({
    resolver: zodResolver(tagSchema),
  });

  const { setToolbar } = usePostsToolbar();

  useEffect(() => {
    setToolbar(
      <>
        <Button variant="outline" size="icon" title={t('admin.tags.newTag', '新建标签')} onClick={openCreate}>
          <Plus />
        </Button>
        <div className="flex items-center gap-1.5">
          <Input
            placeholder={t('admin.tags.searchPlaceholder', '搜索标签…')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && setKeyword(search.trim())}
            className="w-56"
          />
          <Button variant="outline" size="icon" title={t('common.search', '搜索')} onClick={() => setKeyword(search.trim())}>
            <Search />
          </Button>
        </div>
      </>
    );
    return () => setToolbar(null);
  }, [search, t]);

  // 标签列表走服务端分页 + 服务端检索：总数与当前区间由页脚显示，翻页能看到全部标签。
  const {
    rows: tags, total, page, pageSize, loading, goToPage, reload: fetchTags,
  } = usePagedList<any>(async (targetPage, perPage) => {
    const response: any = await tagsApi.list({ page: targetPage, per_page: perPage, search: keyword });
    const result = readListResult(response);
    return { rows: result.rows, total: result.total };
  }, { deps: [keyword], onError: () => toast.error(t('admin.tags.toast.fetchFailed', '获取标签失败')) });

  const openCreate = () => { setEditingId(null); reset({ name: '', slug: '', description: '' }); setIsModalOpen(true); };
  const openEdit = (tag: any) => { setEditingId(tag.id); reset({ name: tag.name, slug: tag.slug, description: tag.description || '' }); setIsModalOpen(true); };

  const onSubmit = async (data: TagForm) => {
    setSubmitting(true);
    try {
      if (editingId) { await tagsApi.update(editingId, data); toast.success(t('admin.common.updateSuccess', '更新成功')); }
      else { await tagsApi.create(data); toast.success(t('admin.common.createSuccess', '创建成功')); }
      setIsModalOpen(false); fetchTags();
    } catch { toast.error(editingId ? t('admin.common.updateFailed', '更新失败') : t('admin.common.createFailed', '创建失败')); }
    finally { setSubmitting(false); }
  };

  const handleDelete = async () => {
    if (!deleteId) return;
    try { await tagsApi.delete(deleteId); toast.success(t('admin.common.deleteSuccess', '删除成功')); fetchTags(); }
    catch { toast.error(t('admin.common.deleteFailed', '删除失败')); }
    finally { setDeleteId(null); }
  };

  return (
    <div>
      {loading ? (
        <LoadingState label={t('common.loading', '加载中…')} />
      ) : tags.length === 0 ? (
        <EmptyState
          title={t('admin.tags.empty', '暂无标签')}
          actionText={t('admin.tags.newTag', '新建标签')}
          onAction={openCreate}
        />
      ) : (
        <div className="flex flex-wrap gap-2.5">
          {tags.map((tag: any) => (
            <div
              key={tag.id}
              onClick={() => openEdit(tag)}
              className="group inline-flex cursor-pointer items-center gap-1.5 border border-border bg-card py-1 pl-3.5 pr-1 transition-colors hover:border-primary hover:bg-primary/5"
            >
              <span className="text-sm font-medium text-foreground">#{tag.name}</span>
              {tag.count > 0 && (
                <span className="rounded-full bg-muted px-1.5 text-xs text-muted-foreground">{tag.count}</span>
              )}
              <span className="opacity-40 transition-opacity group-hover:opacity-100">
                <RowAction
                  icon={X}
                  tone="danger"
                  size="xs"
                  title={t('common.delete', '删除')}
                  onClick={(e) => { e.stopPropagation(); setDeleteId(tag.id); }}
                />
              </span>
            </div>
          ))}
        </div>
      )}

      <ListPagination page={page} pageSize={pageSize} total={total} onPageChange={goToPage} />

      {/* Create / edit modal */}
      <Dialog open={isModalOpen} onOpenChange={setIsModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingId ? t('admin.tags.editTag', '编辑标签') : t('admin.tags.newTag', '新建标签')}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmit(onSubmit)} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label>{t('admin.common.name', '名称')}</Label>
              <Input {...register('name')} aria-invalid={errors.name ? true : undefined} />
              {errors.name && <p className="text-sm text-destructive">{errors.name.message}</p>}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>Slug</Label>
              <Input {...register('slug')} aria-invalid={errors.slug ? true : undefined} />
              {errors.slug && <p className="text-sm text-destructive">{errors.slug.message}</p>}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setIsModalOpen(false)}>
                {t('admin.common.cancel', '取消')}
              </Button>
              <Button type="submit" disabled={submitting}>
                {editingId ? t('admin.common.save', '保存') : t('admin.common.create', '创建')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!deleteId}
        onOpenChange={(o) => !o && setDeleteId(null)}
        onConfirm={handleDelete}
        title={t('admin.posts.confirmDeleteTitle', '确认删除')}
        message={t('admin.tags.confirmDeleteMessage', '删除后无法恢复，是否确认删除此标签？')}
      />
    </div>
  );
}
