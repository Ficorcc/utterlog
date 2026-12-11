import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { linksApi, optionsApi } from '@/lib/api';
import { Button, Card, Input, Label, LoadingState, Textarea } from '@/components/ui/shadcn';
import {
  AURELIA_ACCENT_DEFAULT,
  AURELIA_COPY_DEFAULTS,
  AURELIA_OPTION_KEYS,
  aureliaAccentForLight,
  aureliaContrastInk,
  normalizeAureliaAccent,
  normalizeAureliaSurface,
  parseAureliaFriendLines,
} from '../../../shared/aurelia-theme';

/**
 * Aurelia（琉璃）主题设置：主色、界面质感、页面文案、友链列表。
 *
 * 对应 WordPress 主题「Aurelia」的 inc/customizer.php（原主题只有一个定制器
 * 分区「Aurelia 界面」）。字段名与原主题保持一致。
 *
 * 这些值写进 options 表，前台主题通过 ThemeContext.options 读取：
 *   aurelia_accent       主色（高亮、按钮、图表）
 *   aurelia_surface      访客首次进入时的界面质感
 *   aurelia_hero_label   首页置顶版块上方的小标签
 *   aurelia_blog_title   文章列表页标题
 *   aurelia_blog_note    文章列表页副标题
 *   aurelia_footer_note  页脚署名（留空则用默认版权行）
 *   aurelia_friends      友链列表（每行 名称|链接|描述|头像|标签1,标签2）
 *
 * 访客在前台「页面设置」里的选择记在 localStorage，优先级高于这里的默认值。
 */

type Settings = {
  accent: string;
  surface: string;
  heroLabel: string;
  blogTitle: string;
  blogNote: string;
  footerNote: string;
  friends: string;
};

const initial: Settings = {
  accent: AURELIA_ACCENT_DEFAULT,
  surface: 'glass',
  heroLabel: AURELIA_COPY_DEFAULTS.heroLabel,
  blogTitle: AURELIA_COPY_DEFAULTS.blogTitle,
  blogNote: AURELIA_COPY_DEFAULTS.blogNote,
  footerNote: '',
  friends: '',
};

/** 站内友链行 → 面板文本框的一行。 */
function linkToLine(row: any) {
  const name = String(row?.name || '');
  const url = String(row?.url || '');
  const desc = String(row?.description || '');
  const avatar = String(row?.logo || row?.icon_url || '');
  // 站内友链只有一个分组字段（group_name），多个标签只取第一个。
  const group = String(row?.group_name || '');
  return [name, url, desc, avatar, group].join(' | ');
}

export default function AureliaSettings() {
  const [settings, setSettings] = useState<Settings>(initial);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [linksTotal, setLinksTotal] = useState(0);

  useEffect(() => {
    optionsApi
      .list()
      .then((response: any) => {
        const options = response.data || response;
        setSettings({
          accent: normalizeAureliaAccent(options[AURELIA_OPTION_KEYS.accent]),
          surface: normalizeAureliaSurface(options[AURELIA_OPTION_KEYS.surface]),
          heroLabel: String(options[AURELIA_OPTION_KEYS.heroLabel] ?? AURELIA_COPY_DEFAULTS.heroLabel),
          blogTitle: String(options[AURELIA_OPTION_KEYS.blogTitle] ?? AURELIA_COPY_DEFAULTS.blogTitle),
          blogNote: String(options[AURELIA_OPTION_KEYS.blogNote] ?? AURELIA_COPY_DEFAULTS.blogNote),
          footerNote: String(options[AURELIA_OPTION_KEYS.footerNote] ?? ''),
          friends: String(options[AURELIA_OPTION_KEYS.friends] ?? ''),
        });
      })
      .catch(() => toast.error('加载 Aurelia 设置失败'))
      .finally(() => setLoading(false));
  }, []);

  const accent = useMemo(() => normalizeAureliaAccent(settings.accent), [settings.accent]);
  const lightAccent = useMemo(() => aureliaAccentForLight(accent), [accent]);

  const save = async () => {
    setSaving(true);
    try {
      await optionsApi.updateMany({
        [AURELIA_OPTION_KEYS.accent]: accent,
        [AURELIA_OPTION_KEYS.surface]: normalizeAureliaSurface(settings.surface),
        [AURELIA_OPTION_KEYS.heroLabel]: settings.heroLabel,
        [AURELIA_OPTION_KEYS.blogTitle]: settings.blogTitle,
        [AURELIA_OPTION_KEYS.blogNote]: settings.blogNote,
        [AURELIA_OPTION_KEYS.footerNote]: settings.footerNote,
        [AURELIA_OPTION_KEYS.friends]: settings.friends,
      });
      toast.success('Aurelia 设置已保存，刷新前台生效');
    } catch {
      toast.error('保存失败');
    } finally {
      setSaving(false);
    }
  };

  /** 从站内友链表读一份，填进文本框（只读，不写库）。 */
  const loadFromSite = async () => {
    try {
      const response: any = await linksApi.list();
      const rows = Array.isArray(response?.data) ? response.data : response?.rows || [];
      setLinksTotal(rows.length);
      if (!rows.length) {
        toast.error('站内还没有友链');
        return;
      }
      setSettings((current) => ({ ...current, friends: rows.map(linkToLine).join('\n') }));
      toast.success(`已载入 ${rows.length} 条站内友链，确认后再点「保存到站内友链」`);
    } catch {
      toast.error('读取站内友链失败');
    }
  };

  /**
   * 把文本框写回站内友链表。
   *
   * 按链接匹配：站内有同链接的 → 更新名称/描述/头像/分组；没有的 → 新增。
   * **不会删除**站内多出来的条目 —— 这个面板只做增量同步，误删要靠后台
   * 「友链」页自己操作。
   */
  const syncToSite = async () => {
    const items = parseAureliaFriendLines(settings.friends);
    if (!items.length) {
      toast.error('文本框里没有可同步的友链（每行至少要有「名称 | 链接」）');
      return;
    }
    setSyncing(true);
    try {
      const response: any = await linksApi.list();
      const rows = Array.isArray(response?.data) ? response.data : response?.rows || [];
      const byUrl = new Map<string, any>();
      rows.forEach((row: any) => {
        const url = String(row?.url || '').trim().replace(/\/+$/, '');
        if (url) byUrl.set(url, row);
      });

      let created = 0;
      let updated = 0;
      for (const item of items) {
        const url = item.url.trim();
        const key = url.replace(/\/+$/, '');
        const existing = byUrl.get(key);
        // 站内已存在的友链：保留它原本的启用状态和分组。
        // 列表接口对登录用户不按 status 过滤，会把「已停用」的友链一起带出来 ——
        // 一律写 status:1 会把停用的友链重新启用；文本框里没写标签时也不要改回 default。
        const payload = {
          name: item.name,
          url,
          description: item.desc,
          logo: item.avatar,
          group_name: item.tags[0] || (existing ? String(existing.group_name || 'default') : 'default'),
          status: existing ? Number(existing.status ?? 1) : 1,
        };
        if (existing?.id) {
          await linksApi.update(existing.id, payload);
          updated += 1;
        } else {
          await linksApi.create(payload);
          created += 1;
        }
      }
      toast.success(`友链已同步：新增 ${created} 条，更新 ${updated} 条`);
      await loadFromSite();
    } catch (error: any) {
      toast.error(error?.response?.data?.error?.message || '同步失败');
    } finally {
      setSyncing(false);
    }
  };

  if (loading) return <LoadingState className="py-5" />;

  return (
    <div className="mt-6 space-y-4">
      <Card className="p-5">
        <h3 className="m-0 text-sm font-semibold text-foreground">主色</h3>
        <p className="mb-0 mt-1.5 text-xs leading-relaxed text-muted-foreground">
          主色决定主题的强调色、按钮与图表配色。深色模式直接用这个颜色；浅色模式会自动压暗一档，
          保证浅色压在浅底上还看得清。
        </p>
        <div className="mt-5 grid max-w-3xl gap-4 border-t border-border pt-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="aurelia-accent">主色</Label>
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label="主色"
                value={accent}
                onChange={(event) => setSettings((current) => ({ ...current, accent: event.target.value }))}
                className="size-10 shrink-0 cursor-pointer border border-border bg-transparent p-0.5"
              />
              <Input
                id="aurelia-accent"
                value={settings.accent}
                onChange={(event) => setSettings((current) => ({ ...current, accent: event.target.value }))}
                placeholder="#e0b184"
                className="font-mono"
              />
            </div>
            <p className="m-0 text-xs text-muted-foreground">
              支持 <code>#e0b184</code> 或省略 <code>#</code> 的写法；填不合法时按默认色 <code>{AURELIA_ACCENT_DEFAULT}</code> 处理。
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="aurelia-surface">默认界面质感</Label>
            <select
              id="aurelia-surface"
              value={settings.surface}
              onChange={(event) => setSettings((current) => ({ ...current, surface: event.target.value }))}
              className="h-10 w-full border border-border bg-transparent px-3 text-sm"
            >
              <option value="glass">磨砂玻璃（默认）</option>
              <option value="paper">纸质白卡</option>
            </select>
            <p className="m-0 text-xs text-muted-foreground">
              访客首次进入时用哪种质感；访客在前台「页面设置」里自己选过之后，以他选的为准。
            </p>
          </div>
        </div>
        <div className="mt-5 grid max-w-3xl gap-3 border-t border-border pt-4 sm:grid-cols-2">
          <div className="rounded border border-border p-3" style={{ background: '#14231c' }}>
            <p className="m-0 mb-2 text-[11px] text-white/50">深色模式</p>
            <span
              className="inline-flex items-center rounded-full px-3 py-1 text-xs font-medium"
              style={{ background: accent, color: aureliaContrastInk(accent) }}
            >
              {accent}
            </span>
          </div>
          <div className="rounded border border-border p-3" style={{ background: '#dcd6c8' }}>
            <p className="m-0 mb-2 text-[11px] text-black/50">浅色模式</p>
            <span
              className="inline-flex items-center rounded-full px-3 py-1 text-xs font-medium"
              style={{ background: lightAccent, color: aureliaContrastInk(lightAccent) }}
            >
              {lightAccent}
            </span>
          </div>
        </div>
      </Card>

      <Card className="p-5">
        <h3 className="m-0 text-sm font-semibold text-foreground">页面文案</h3>
        <p className="mb-0 mt-1.5 text-xs leading-relaxed text-muted-foreground">
          主题自己写死的几处文案。留空则用原主题的默认文案。
        </p>
        <div className="mt-5 grid max-w-3xl gap-4 border-t border-border pt-4">
          <div className="space-y-2">
            <Label htmlFor="aurelia-hero-label">首页置顶版块上方的小标签</Label>
            <Input
              id="aurelia-hero-label"
              value={settings.heroLabel}
              placeholder={AURELIA_COPY_DEFAULTS.heroLabel}
              onChange={(event) => setSettings((current) => ({ ...current, heroLabel: event.target.value }))}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="aurelia-blog-title">文章列表页标题</Label>
            <Input
              id="aurelia-blog-title"
              value={settings.blogTitle}
              placeholder={AURELIA_COPY_DEFAULTS.blogTitle}
              onChange={(event) => setSettings((current) => ({ ...current, blogTitle: event.target.value }))}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="aurelia-blog-note">文章列表页副标题</Label>
            <Input
              id="aurelia-blog-note"
              value={settings.blogNote}
              placeholder={AURELIA_COPY_DEFAULTS.blogNote}
              onChange={(event) => setSettings((current) => ({ ...current, blogNote: event.target.value }))}
            />
            <p className="m-0 text-xs text-muted-foreground">只影响「全部文章」列表页；分类页、标签页仍用分类名与标签名。</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="aurelia-footer-note">页脚署名</Label>
            <Input
              id="aurelia-footer-note"
              value={settings.footerNote}
              placeholder="留空则显示默认版权行"
              onChange={(event) => setSettings((current) => ({ ...current, footerNote: event.target.value }))}
            />
          </div>
        </div>
      </Card>

      <Card className="p-5">
        <h3 className="m-0 text-sm font-semibold text-foreground">友链列表</h3>
        <p className="mb-0 mt-1.5 text-xs leading-relaxed text-muted-foreground">
          每行一条：<code>名称 | 链接 | 描述 | 头像地址 | 标签</code>（用竖线分隔，空项留空即可；<code>#</code> 开头的行当注释忽略）。
          这里的列表与站内「友链」是同一份数据 —— 点「保存到站内友链」会按链接匹配更新或新增站内条目，
          不会删除站内已有的链接，已停用的友链也会保持停用。
        </p>
        <div className="mt-5 grid max-w-3xl gap-3 border-t border-border pt-4">
          <Textarea
            value={settings.friends}
            rows={10}
            spellCheck={false}
            placeholder={'西风 | https://example.com | 记录生活的地方 | https://example.com/avatar.png | 互关\n小林 | https://xiaolin.com | 记录生活分享美好 | | 友链'}
            onChange={(event) => setSettings((current) => ({ ...current, friends: event.target.value }))}
            className="font-mono text-xs"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" onClick={loadFromSite}>从站内友链载入</Button>
            <Button type="button" variant="outline" disabled={syncing} onClick={syncToSite}>
              {syncing ? '同步中…' : '保存到站内友链'}
            </Button>
            {linksTotal > 0 ? (
              <span className="text-xs text-muted-foreground">站内共 {linksTotal} 条友链</span>
            ) : null}
          </div>
          <p className="m-0 text-xs text-muted-foreground">
            面板里改完记得再点底部的「保存设置」，文本框内容才会存进 options。
          </p>
        </div>
      </Card>

      <div className="flex justify-end border-t border-border pt-4">
        <Button onClick={save} disabled={saving}>{saving ? '保存中…' : '保存设置'}</Button>
      </div>
    </div>
  );
}
