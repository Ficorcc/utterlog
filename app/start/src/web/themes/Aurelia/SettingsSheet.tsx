'use client';

/**
 * Aurelia · 琉璃 —— 页面设置面板
 *
 * 对应原主题 footer.php 的 #panel-settings 与 theme.js 的设置段：
 * 界面质感（磨砂玻璃 / 纸质白卡）、外观模式（日 / 夜 / 跟随系统）、
 * 玻璃强度、正文字号、阅读栏宽。所有偏好只存在这台设备上。
 */

import { useEffect, useState } from 'react';
import { AURELIA_PANEL_EVENT, Icon, lockBodyScroll, unlockBodyScroll, useAureliaPrefs, type AureliaGlass, type AureliaFont, type AureliaMode, type AureliaSurface, type AureliaWidth } from './aurelia-shared';

function Segmented<T extends string>({
  name,
  value,
  options,
  onChange,
}: {
  name: string;
  value: T;
  options: { value: T; label: string; icon?: string }[];
  onChange: (next: T) => void;
}) {
  return (
    <div className="segmented" data-setting={name} role="group">
      {options.map((option) => (
        <button
          type="button"
          key={option.value}
          className={option.value === value ? 'is-active' : ''}
          aria-pressed={option.value === value}
          data-value={option.value}
          onClick={() => onChange(option.value)}
        >
          {option.icon ? <Icon name={option.icon} size={15} /> : null}
          {option.label}
        </button>
      ))}
    </div>
  );
}

export default function SettingsSheet() {
  const { prefs, update, reset } = useAureliaPrefs();
  const [open, setOpen] = useState(false);

  const close = () => {
    setOpen(false);
    unlockBodyScroll();
  };

  useEffect(() => {
    const onPanel = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail !== 'settings') return;
      setOpen(true);
      lockBodyScroll();
    };
    window.addEventListener(AURELIA_PANEL_EVENT, onPanel);
    return () => window.removeEventListener(AURELIA_PANEL_EVENT, onPanel);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <section
      className={`sheet sheet--settings${open ? ' is-open' : ''}`}
      id="panel-settings"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-title"
      hidden={!open}
    >
      <header className="sheet__head">
        <div>
          <p className="eyebrow"><span>页面设置</span></p>
          <h2 className="sheet__title" id="settings-title">把界面调到你顺手的样子</h2>
        </div>
        <button className="sheet__close" type="button" data-panel-close aria-label="关闭设置" onClick={close}>
          <Icon name="close" size={18} />
        </button>
      </header>

      <div className="setting">
        <div className="setting__label">
          <span>界面质感</span>
          <small>玻璃与纸面可随时互换</small>
        </div>
        <Segmented<AureliaSurface>
          name="surface"
          value={prefs.surface}
          onChange={(value) => update({ surface: value })}
          options={[
            { value: 'glass', label: '磨砂玻璃', icon: 'layers' },
            { value: 'paper', label: '纸质白卡', icon: 'book' },
          ]}
        />
      </div>

      <div className="setting">
        <div className="setting__label">
          <span>外观模式</span>
          <small>日夜切换也可用左下角按钮</small>
        </div>
        <Segmented<AureliaMode>
          name="theme"
          value={prefs.theme}
          onChange={(value) => update({ theme: value })}
          options={[
            { value: 'light', label: '浅色', icon: 'sun' },
            { value: 'dark', label: '深色', icon: 'moon' },
            { value: 'auto', label: '跟随系统' },
          ]}
        />
      </div>

      <div className="setting" data-only-glass>
        <div className="setting__label">
          <span>玻璃质感</span>
          <small>背景越复杂，越适合厚重一档</small>
        </div>
        <Segmented<AureliaGlass>
          name="glass"
          value={prefs.glass}
          onChange={(value) => update({ glass: value })}
          options={[
            { value: 'clear', label: '清透' },
            { value: 'soft', label: '标准' },
            { value: 'solid', label: '厚重' },
          ]}
        />
      </div>

      <div className="setting">
        <div className="setting__label">
          <span>正文字号</span>
          <small>只影响阅读区域的正文</small>
        </div>
        <Segmented<AureliaFont>
          name="font"
          value={prefs.font}
          onChange={(value) => update({ font: value })}
          options={[
            { value: 'compact', label: '紧凑' },
            { value: 'regular', label: '标准' },
            { value: 'large', label: '舒展' },
          ]}
        />
      </div>

      <div className="setting">
        <div className="setting__label">
          <span>阅读栏宽</span>
          <small>适合宽屏或长文</small>
        </div>
        <Segmented<AureliaWidth>
          name="width"
          value={prefs.width}
          onChange={(value) => update({ width: value })}
          options={[
            { value: 'narrow', label: '常规' },
            { value: 'wide', label: '宽松' },
          ]}
        />
      </div>

      <footer className="sheet__foot">
        <button className="pill pill--ghost" type="button" data-settings-reset onClick={reset}>恢复默认</button>
        <span className="sheet__foot-note">设置只保存在这台设备上</span>
      </footer>
    </section>
  );
}
