import { CloudUpload, Database, Settings as SettingsIcon, AlertTriangle, Loader2 } from 'lucide-react';

import { lazy, Suspense, useState, useEffect } from 'react';
import { optionsApi } from '@/lib/api';
import api from '@/lib/api';
import toast from 'react-hot-toast';
import { MetricCard, MetricGrid, RowActions } from '@/components/ui';
import {
  Button, buttonVariants, Card, ConfirmDialog, Label,
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
  Table, TableHeader, TableBody, TableRow, TableHead, TableCell,
} from '@/components/ui/shadcn';
import { cn } from '@/lib/utils';
import SyncSitesPanel from '@/components/SyncSitesPanel';
import RebuildStatsPanel from '@/components/RebuildStatsPanel';
import { useI18n } from '@/lib/i18n';

const Plugins = lazy(() => import('./Plugins'));
// 上游 v3.0.0 把这个类型导出成受控组件用的 ToolsTab；本站把「插件」也收进
// 同一排子标签，类型名沿用上游的，只是多一个 'plugins'。
export type ToolsTab = 'backup' | 'wp-sync' | 'typecho-sync' | 'plugins';

export default function ToolsPage({ initialTab = 'wp-sync' }: { initialTab?: ToolsTab }) {
  const { t } = useI18n();
  // 2026-05: 移除「导入工具」tab —— 历史 WordPress XML 导入只是初版临时
  // 入口，已被「WordPress 同步」插件 + 推送流程完全取代。Typecho 走同样
  // 的同步插件，没必要再保留 XML 上传那个分支。
  //
  // 上游 v3.0.0 改成了受控写法（activeTab / onTabChange 由路由的 search
  // 参数驱动），但本站把「工具」整页收在「设置 → 工具」里，由 Settings.tsx
  // 以 initialTab 的形式挂载（合并后的 Settings.tsx 仍是这么调的），所以这里
  // 保留本站的内部状态写法。
  const [activeTab, setActiveTab] = useState<ToolsTab>(initialTab);

  // Backup state
  const [stats, setStats] = useState<any>(null);
  const [backups, setBackups] = useState<any[]>([]);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [deleteBackupName, setDeleteBackupName] = useState('');
  const [importFile, setImportFile] = useState<File | null>(null);

  // Backup settings
  const [backupDest, setBackupDest] = useState('local');
  const [backupSchedule, setBackupSchedule] = useState('off');
  const [backupKeep, setBackupKeep] = useState('10');
  const [s3Configured, setS3Configured] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);

  useEffect(() => { if (activeTab === 'backup') { fetchBackupData(); fetchBackupSettings(); } }, [activeTab]);

  // Backup handlers
  const fetchBackupData = async () => {
    try {
      const [statsRes, listRes]: any[] = await Promise.all([
        api.get('/backup/stats'),
        api.get('/backup/list'),
      ]);
      setStats(statsRes.data || statsRes);
      setBackups(listRes.data || []);
    } catch {
      toast.error('读取备份信息失败');
    }
  };

  const createBackup = async () => {
    setCreating(true);
    try {
      await api.post('/backup/create');
      toast.success(t('admin.tools.toast.backupCreated', '备份创建成功'));
      fetchBackupData();
    } catch (e: any) {
      toast.error(e?.response?.data?.error?.message || e?.response?.data?.message || t('admin.tools.toast.backupFailed', '备份失败'));
    }
    setCreating(false);
  };

  const deleteBackup = async (filename: string) => {
    try {
      await api.delete(`/backup/${filename}`);
      toast.success(t('admin.common.deleted', '已删除'));
      setDeleteBackupName('');
      fetchBackupData();
    } catch (e: any) {
      toast.error(e?.response?.data?.error?.message || e?.response?.data?.message || t('admin.common.deleteFailed', '删除失败'));
    }
  };

  const downloadBackup = async (filename: string) => {
    try {
      const file = await api.get<Blob, Blob>(`/backup/download/${encodeURIComponent(filename)}`, { responseType: 'blob' });
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch {
      toast.error(t('admin.tools.toast.downloadFailed', '下载备份失败'));
    }
  };

  const fetchBackupSettings = async () => {
    try {
      const r: any = await optionsApi.list();
      const opts = r.data || r;
      setBackupDest(opts.backup_destination || 'local');
      setBackupSchedule(opts.backup_schedule || 'off');
      setBackupKeep(opts.backup_keep || '10');
      setS3Configured(!!(opts.s3_endpoint && opts.s3_bucket && opts.s3_access_key));
    } catch {
      toast.error('读取备份设置失败');
    }
  };

  const saveBackupSettings = async () => {
    setSavingSettings(true);
    try {
      await optionsApi.updateMany({
        backup_destination: backupDest,
        backup_schedule: backupSchedule,
        backup_keep: backupKeep,
      });
      toast.success(t('admin.tools.toast.backupSettingsSaved', '备份设置已保存'));
    } catch { toast.error(t('admin.settings.toast.saveFailed', '保存失败')); }
    setSavingSettings(false);
  };

  const handleBackupImportSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    e.target.value = '';
    if (file) setImportFile(file);
  };

  const confirmBackupImport = async () => {
    if (!importFile) return;
    setImporting(true);
    const fd = new FormData();
    fd.append('file', importFile);
    try {
      const r: any = await api.post('/backup/import', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      const emptied: string[] = Array.isArray(r.data?.emptied_tables) ? r.data.emptied_tables : [];
      toast.success(
        t('admin.tools.toast.restoreSuccess', '恢复成功！数据库：{db}, 文件：{files}', { db: r.data?.db_restored ? '✓' : '✗', files: r.data?.files || 0 })
        + (emptied.length
          ? t('admin.tools.toast.restoreEmptied', '（备份里没有的 {n} 张表已一并清空，回到备份时点：{tables}）', { n: emptied.length, tables: emptied.join('、') })
          : ''),
      );
      setImportFile(null);
      fetchBackupData();
    } catch (e: any) {
      toast.error(e?.response?.data?.error?.message || e?.response?.data?.message || t('admin.tools.toast.importFailed', '导入失败'));
    }
    setImporting(false);
  };

  const formatSize = (bytes: number) => {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
    return (bytes / 1024 / 1024 / 1024).toFixed(1) + ' GB';
  };

  const tabs = [
    { key: 'wp-sync' as const, label: t('admin.tools.tabs.wpSync', 'WordPress 同步') },
    { key: 'typecho-sync' as const, label: t('admin.tools.tabs.typechoSync', 'Typecho 同步') },
    { key: 'backup' as const, label: t('admin.tools.tabs.backup', '备份恢复') },
    { key: 'plugins' as const, label: t('admin.nav.plugins', '插件') },
  ];

  return (
    <div>
      {/* Tabs */}
      <div className="settings-tab-nav mb-5 flex gap-0 overflow-x-auto border-b border-border">
        {tabs.map(tab => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={cn(
              'shrink-0 whitespace-nowrap border-b-2 px-5 py-2.5 text-sm transition-colors',
              activeTab === tab.key
                ? 'border-primary font-semibold text-primary'
                : 'border-transparent font-normal text-muted-foreground hover:text-foreground',
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* ==================== WordPress 同步 ==================== */}
      {activeTab === 'plugins' && (
        <Suspense fallback={<Loader2 className="size-4 animate-spin" aria-label="Loading" />}>
          <Plugins />
        </Suspense>
      )}
      {activeTab === 'wp-sync' && (
        <>
          <SyncSitesPanel platform="wordpress" />
          <RebuildStatsPanel />
        </>
      )}

      {/* ==================== Typecho 同步 ==================== */}
      {activeTab === 'typecho-sync' && (
        <>
          <SyncSitesPanel platform="typecho" />
          <RebuildStatsPanel />
        </>
      )}

          {/* ==================== 备份恢复 ==================== */}
      {activeTab === 'backup' && (
        <>
          {stats && (
            <MetricGrid compact>
              <MetricCard label={t('admin.tools.backup.dbSize', '数据库大小')} value={stats.db_size || '-'} />
              <MetricCard label={t('admin.tools.backup.uploadsSize', '附件大小')} value={stats.uploads_size || '-'} />
              <MetricCard label={t('admin.tools.backup.count', '备份数量')} value={stats.backup_count || 0} />
            </MetricGrid>
          )}

          <div className="mb-5 flex gap-2">
            <Button onClick={createBackup} disabled={creating}>
              {creating ? <Loader2 className="size-4 animate-spin" /> : <Database className="size-4" />} {t('admin.tools.backup.create', '创建备份')}
            </Button>
            <label className={cn(buttonVariants({ variant: 'outline' }), 'cursor-pointer')}>
              <input type="file" accept=".zip" onChange={handleBackupImportSelect} className="hidden" />
              <CloudUpload className="size-4" /> {importing ? t('admin.common.importing', '导入中…') : t('admin.tools.backup.importBackup', '导入备份')}
            </label>
          </div>

          {/* Backup Settings */}
          <Card className="mb-5 p-5">
            <div className="mb-4 flex items-center gap-2">
              <SettingsIcon className="size-4" />
              <h3 className="text-sm font-semibold text-foreground">{t('admin.tools.backup.settings', '备份设置')}</h3>
            </div>
            <div className="grid grid-cols-3 gap-4">
              <div>
                <Label className="mb-1.5 block text-xs-plus text-foreground">{t('admin.tools.backup.autoBackup', '自动备份')}</Label>
                <Select value={backupSchedule} onValueChange={(v) => setBackupSchedule((v as string) ?? '')}>
                  <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="off">{t('admin.common.off', '关闭')}</SelectItem>
                    <SelectItem value="daily">{t('admin.tools.backup.daily', '每天')}</SelectItem>
                    <SelectItem value="weekly">{t('admin.tools.backup.weekly', '每周')}</SelectItem>
                    <SelectItem value="monthly">{t('admin.tools.backup.monthly', '每月')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="mb-1.5 block text-xs-plus text-foreground">{t('admin.tools.backup.destination', '存储位置')}</Label>
                <Select value={backupDest} onValueChange={(v) => setBackupDest((v as string) ?? '')}>
                  <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="local">{t('admin.tools.backup.localServer', '本地服务器')}</SelectItem>
                    <SelectItem value="s3" disabled={!s3Configured}>S3 {!s3Configured ? t('admin.tools.backup.notConfigured', '(未配置)') : ''}</SelectItem>
                    <SelectItem value="r2" disabled={!s3Configured}>Cloudflare R2 {!s3Configured ? t('admin.tools.backup.notConfigured', '(未配置)') : ''}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="mb-1.5 block text-xs-plus text-foreground">{t('admin.tools.backup.keep', '保留数量')}</Label>
                <Select value={backupKeep} onValueChange={(v) => setBackupKeep((v as string) ?? '')}>
                  <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="5">{t('admin.tools.backup.keepRecent', '最近 {count} 份', { count: 5 })}</SelectItem>
                    <SelectItem value="10">{t('admin.tools.backup.keepRecent', '最近 {count} 份', { count: 10 })}</SelectItem>
                    <SelectItem value="20">{t('admin.tools.backup.keepRecent', '最近 {count} 份', { count: 20 })}</SelectItem>
                    <SelectItem value="50">{t('admin.tools.backup.keepRecent', '最近 {count} 份', { count: 50 })}</SelectItem>
                    <SelectItem value="0">{t('admin.common.unlimited', '不限制')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            {(backupDest === 's3' || backupDest === 'r2') && !s3Configured && (
              <p className="mt-2.5 flex items-center gap-1.5 text-xs text-destructive">
                <AlertTriangle className="size-4" />
                {t('admin.tools.backup.configureStoragePrefix', '请先在')} <a href="/admin/settings#media" className="font-medium text-primary">{t('admin.tools.backup.storageSettingsLink', '系统设置 > 存储')}</a> {t('admin.tools.backup.configureStorageSuffix', '中配置 {driver} 连接信息', { driver: backupDest === 'r2' ? 'R2' : 'S3' })}
              </p>
            )}
            <div className="mt-3.5 flex items-center justify-between">
              <p className="text-2xs text-muted-foreground">
                {backupSchedule !== 'off'
                  ? t('admin.tools.backup.scheduleEnabled', '自动备份已开启（{schedule}），备份到{destination}', {
                    schedule: backupSchedule === 'daily' ? t('admin.tools.backup.daily', '每天') : backupSchedule === 'weekly' ? t('admin.tools.backup.weekly', '每周') : t('admin.tools.backup.monthly', '每月'),
                    destination: backupDest === 'local' ? t('admin.tools.backup.local', '本地') : backupDest === 'r2' ? 'R2' : 'S3',
                  })
                  : t('admin.tools.backup.scheduleOff', '自动备份未开启，仅支持手动创建')}
              </p>
              <Button onClick={saveBackupSettings} disabled={savingSettings} variant="secondary" size="sm">
                {savingSettings && <Loader2 className="size-4 animate-spin" />}
                {t('admin.common.save', '保存')}
              </Button>
            </div>
          </Card>

          <p className="mb-4 text-xs text-muted-foreground">
            {t('admin.tools.backup.includes', '备份包含：数据库完整导出{uploads}。{cloudNote}导入时自动恢复。', {
              // 按后端给的权威判据显示（uploads_included）：它和创建备份用的是
              // 同一个函数。不用 media_driver —— 站点可以在磁盘上传的同时把
              // 部分目录指到云端，两个判据会给出相反的结论。
              uploads: stats?.uploads_included
                ? t('admin.tools.backup.localUploads', ' + 本地附件')
                : '',
              cloudNote: !stats?.uploads_included
                ? t('admin.tools.backup.cloudNote', '附件已存储在云端，无需重复备份。')
                : '',
            })}
          </p>

          {/* 窄屏横向滚动：独立备份页下线后，备份列表挪到「工具 → 备份恢复」，
              移动端的横向滚动处理跟着挪过来（原来在 pages/Backup.tsx）。 */}
          <Card className="overflow-x-auto p-0 md:overflow-hidden">
            <div className="max-md:overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('admin.tools.backup.filename', '文件名')}</TableHead>
                  <TableHead>{t('admin.common.size', '大小')}</TableHead>
                  <TableHead>{t('admin.common.createdAt', '创建时间')}</TableHead>
                  <TableHead className="w-30">{t('admin.common.actions', '操作')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {backups.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={4} className="py-10 text-center text-sm text-muted-foreground">
                      {t('admin.tools.backup.empty', '暂无备份，点击“创建备份”开始')}
                    </TableCell>
                  </TableRow>
                ) : (
                  backups.map((b: any, index: number) => (
                    <TableRow key={b.filename || index}>
                      <TableCell className="font-medium text-foreground">{b.filename}</TableCell>
                      <TableCell className="text-muted-foreground">{formatSize(b.size || 0)}</TableCell>
                      <TableCell className="text-muted-foreground">{b.created}</TableCell>
                      <TableCell>
                        <div className="flex gap-1.5">
                          <Button variant="outline" size="sm" className="h-7 px-2 text-2xs" onClick={() => downloadBackup(b.filename)}>
                            {t('admin.common.download', '下载')}
                          </Button>
                          <RowActions onDelete={() => setDeleteBackupName(b.filename)} />
                        </div>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
            </div>
          </Card>
        </>
      )}

      <ConfirmDialog
        open={!!deleteBackupName}
        onOpenChange={(o) => !o && setDeleteBackupName('')}
        onConfirm={() => deleteBackup(deleteBackupName)}
        title={t('admin.tools.confirm.deleteBackupTitle', '删除备份')}
        message={t('admin.tools.confirm.deleteBackup', '确定删除此备份？')}
        confirmText={t('admin.common.delete', '删除')}
      />

      <ConfirmDialog
        open={!!importFile}
        onOpenChange={(o) => !o && !importing && setImportFile(null)}
        onConfirm={confirmBackupImport}
        title={t('admin.tools.confirm.backupImportTitle', '导入备份')}
        message={t('admin.tools.confirm.backupImport', '导入备份将覆盖当前数据，确定继续？恢复是把数据库回到备份那一刻：备份里有的表按备份内容覆盖，备份里没有的表（比如备份之后才建的）会一并清空 —— 恢复后不会留下「一半新一半旧」的数据。附件文件按备份里的内容还原。')}
        confirmText={t('admin.tools.importBackup', '导入备份')}
      />

    </div>
  );
}
