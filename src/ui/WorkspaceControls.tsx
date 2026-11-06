import { useEffect, useRef, useState } from 'react';
import type { WorkspaceController } from './useWorkspaceLayout';
import { PANEL_REGISTRY, type WorkspaceMode } from './workspaceLayout';
import { panelTitle } from './WorkspacePanelGroup';

export function WorkspaceControls({
  workspace,
  mode,
  onMode,
  canEdit,
}: {
  workspace: WorkspaceController;
  mode: WorkspaceMode;
  onMode: (mode: WorkspaceMode) => void;
  canEdit: boolean;
}) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (host.current?.contains(event.target as Node)) return;
      host.current
        ?.querySelectorAll('details[open]')
        .forEach((details) => details.removeAttribute('open'));
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, []);
  return (
    <div
      className="workspace-controls"
      ref={host}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          const details = (event.target as HTMLElement).closest('details');
          details?.removeAttribute('open');
          details?.querySelector('summary')?.focus();
        }
      }}
    >
      <label className="workspace-preset-label">
        工作区
        <select
          aria-label="工作区预设"
          value={workspace.activePresetId}
          onChange={(event) => {
            const next = workspace.applyPreset(event.target.value);
            if (next) onMode(next);
            setMessage('');
          }}
        >
          {workspace.presets.map((preset) => (
            <option key={preset.id} value={preset.id} disabled={preset.mode === 'page' && !canEdit}>
              {preset.name}
            </option>
          ))}
        </select>
      </label>
      {workspace.modified && <span className="workspace-adjusted">已调整</span>}
      <button
        onClick={() => {
          workspace.savePreset();
          setMessage('已保存当前工作区');
        }}
      >
        保存布局
      </button>
      <details className="workspace-popover">
        <summary
          onClick={() => {
            setName('');
            setError('');
          }}
        >
          另存为
        </summary>
        <form
          className="workspace-popover-body"
          onSubmit={(event) => {
            event.preventDefault();
            const id = workspace.saveAs(name);
            if (!id) {
              setError('请输入不重复的名称（1—40 字，最多 20 个自定义工作区）。');
              return;
            }
            event.currentTarget.closest('details')?.removeAttribute('open');
            host.current?.querySelector<HTMLSelectElement>('select')?.focus();
            setMessage('新工作区已保存');
          }}
        >
          <label>
            工作区名称
            <input value={name} maxLength={40} onChange={(event) => setName(event.target.value)} />
          </label>
          <button type="submit">创建工作区</button>
          {error && <p role="alert">{error}</p>}
        </form>
      </details>
      <details className="workspace-popover">
        <summary>面板</summary>
        <div
          className="workspace-popover-body panel-placement-menu"
          role="group"
          aria-label="面板位置"
        >
          <p className="help">选择面板的位置；隐藏的面板可随时在这里找回。</p>
          {PANEL_REGISTRY.filter((panel) => panel.modes.includes(mode)).map((panel) => {
            const side = workspace.layout.leftPanels.includes(panel.id)
              ? 'left'
              : workspace.layout.rightPanels.includes(panel.id)
                ? 'right'
                : 'hidden';
            return (
              <label key={panel.id}>
                <span>{panelTitle(panel.id, mode)}</span>
                <select
                  aria-label={`${panelTitle(panel.id, mode)}位置`}
                  value={side}
                  onChange={(event) =>
                    workspace.placePanel(
                      panel.id,
                      event.target.value as 'left' | 'right' | 'hidden',
                    )
                  }
                >
                  <option value="left">左侧</option>
                  <option value="right">右侧</option>
                  <option value="hidden">隐藏</option>
                </select>
              </label>
            );
          })}
        </div>
      </details>
      <span className="workspace-save-message" role="status">
        {message}
      </span>
    </div>
  );
}
