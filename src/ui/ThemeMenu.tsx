import { useCallback, useEffect, useRef, useState } from 'react';
import { version as appVersion } from '../../package.json';
import { Icon } from './Icons';
import { THEMES, type ThemeId } from './themes';
import { ShortcutSettings } from './ShortcutSettings';

const SETTINGS_SECTIONS = [
  { id: 'appearance', label: '外观', note: '主题与显示', future: false },
  { id: 'shortcuts', label: '快捷键', note: '查找与改键', future: false },
  { id: 'editing', label: '编辑', note: '吸附与工具', future: true },
  { id: 'playback', label: '播放', note: '预览与音频', future: true },
  { id: 'agent', label: 'Agent', note: '连接与目录', future: true },
  { id: 'about', label: '关于', note: '应用版本', future: false },
] as const;

type SettingsSection = (typeof SETTINGS_SECTIONS)[number]['id'];

export function ThemeMenu({
  theme,
  onTheme,
}: {
  theme: ThemeId;
  onTheme: (theme: ThemeId) => void;
}) {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<SettingsSection>('appearance');
  const rootRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  const close = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) toggleRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    setSection('appearance');
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      close(true);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target === backdropRef.current) close();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    dialogRef.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"]')?.focus();
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, close]);

  function choose(next: ThemeId) {
    onTheme(next);
    close();
  }

  const current = SETTINGS_SECTIONS.find((item) => item.id === section) ?? SETTINGS_SECTIONS[0];

  return (
    <div ref={rootRef} className="settings-control">
      <button
        ref={toggleRef}
        type="button"
        className="settings-toggle"
        aria-label="设置"
        aria-expanded={open}
        aria-haspopup="dialog"
        title="工作台设置"
        onClick={() => setOpen(true)}
      >
        <Icon name="settings" size={14} />
        <span>设置</span>
      </button>
      {open && (
        <div ref={backdropRef} className="settings-backdrop">
          <div
            ref={dialogRef}
            className={
              'settings-dialog' + (section === 'shortcuts' ? ' settings-dialog-shortcuts' : '')
            }
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-title"
          >
            <div className="settings-dialog-head">
              <div className="settings-heading">
                <span className="eyebrow">设置</span>
                <strong id="settings-title">工作台设置</strong>
              </div>
              <button
                type="button"
                className="settings-close"
                aria-label="关闭设置"
                onClick={() => close(true)}
              >
                <Icon name="x" size={14} />
              </button>
            </div>

            <div className="settings-body">
              <nav className="settings-nav" role="tablist" aria-label="设置分类">
                {SETTINGS_SECTIONS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    id={`settings-tab-${item.id}`}
                    aria-selected={section === item.id}
                    aria-controls={`settings-panel-${item.id}`}
                    className={section === item.id ? 'active' : ''}
                    onClick={() => setSection(item.id)}
                  >
                    <span>{item.label}</span>
                    <small>{item.note}</small>
                    {item.future && <em>预留</em>}
                  </button>
                ))}
              </nav>

              <section
                className="settings-content"
                role="tabpanel"
                id={`settings-panel-${section}`}
                aria-labelledby={`settings-tab-${section}`}
              >
                {section === 'appearance' ? (
                  <>
                    <p className="help">
                      选择一套编辑器主题。切换立即生效并记住；只影响编辑器外壳与导航，不改作品画面颜色。
                    </p>
                    <div className="theme-options" role="menu" aria-label="编辑器主题">
                      {THEMES.map((option) => (
                        <button
                          key={option.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={theme === option.id}
                          className={`theme-option ${theme === option.id ? 'active' : ''}`}
                          onClick={() => choose(option.id)}
                        >
                          <span
                            className="theme-preview-mini"
                            aria-hidden="true"
                            style={{ background: option.swatches[0] }}
                          >
                            <span
                              className="theme-mini-bar"
                              style={{ background: option.native.background }}
                            >
                              <i style={{ background: option.swatches[1], opacity: 0.45 }} />
                              <i style={{ background: option.swatches[2] }} />
                            </span>
                            <span className="theme-mini-body">
                              <span
                                className="theme-mini-rail"
                                style={{ background: option.native.background }}
                              />
                              <span
                                className="theme-mini-stage"
                                style={{ borderColor: option.swatches[2] }}
                              >
                                <i style={{ background: option.swatches[3] }} />
                              </span>
                            </span>
                          </span>
                          <span className="theme-copy">
                            <strong>{option.name}</strong>
                            <small>{option.description}</small>
                          </span>
                          <span className="theme-mode">{option.mode === 'dark' ? '暗' : '亮'}</span>
                        </button>
                      ))}
                    </div>
                    <p className="settings-footnote">主题会继续扩充；其他设置分类也已预留入口。</p>
                  </>
                ) : section === 'shortcuts' ? (
                  <ShortcutSettings />
                ) : section === 'about' ? (
                  <section aria-label="应用版本">
                    <h3>未视之视 · Ubfoldia</h3>
                    <p>应用版本 {appVersion}</p>
                  </section>
                ) : (
                  <div className="settings-placeholder">
                    <span className="eyebrow">预留</span>
                    <h3>{current.label}设置</h3>
                    <p>
                      设置窗口框架已接入，这里暂时不放置未实现的开关。后续会把这一类设置集中到同一分类，而不是继续散落在功能区。
                    </p>
                    <small>可在左侧选择外观或快捷键。</small>
                  </div>
                )}
              </section>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
