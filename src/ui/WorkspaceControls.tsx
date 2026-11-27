import { useState } from 'react';
import { Icon } from './Icons';
import type { WorkspaceController } from './useWorkspaceLayout';
import type { WorkspaceMode } from './workspaceLayout';
import { WorkspacePopover } from './WorkspacePopover';

export function WorkspaceControls({
  workspace,
  onMode,
  canEdit,
}: {
  workspace: WorkspaceController;
  onMode: (mode: WorkspaceMode) => void;
  canEdit: boolean;
}) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const builtin = ['edit', 'flow', 'review'].includes(workspace.activePresetId);
  return (
    <div className="workspace-controls">
      <WorkspacePopover
        label="工作区"
        trigger={
          <>
            <Icon name="layout-grid" size={13} />
            <span>工作区</span>
            <Icon name="chevron-down" size={12} />
          </>
        }
      >
        {(close) => (
          <>
            <div className="workspace-menu-heading">
              工作区{workspace.modified ? ' · 已调整' : ''}
            </div>
            {workspace.presets.map((preset) => (
              <button
                type="button"
                key={preset.id}
                aria-pressed={preset.id === workspace.activePresetId}
                disabled={preset.mode === 'page' && !canEdit}
                onClick={() => {
                  const next = workspace.applyPreset(preset.id);
                  if (next) onMode(next);
                  setNaming(false);
                  setMessage('');
                  close();
                }}
              >
                <span>{preset.name}</span>
                <span aria-hidden="true">{preset.id === workspace.activePresetId ? '✓' : ''}</span>
              </button>
            ))}
            <hr />
            <button
              type="button"
              onClick={() => {
                workspace.savePreset();
                setMessage('已保存当前工作区');
                close();
              }}
            >
              保存布局
            </button>
            <button
              type="button"
              onClick={() => {
                setNaming(!naming);
                setName('');
                setError('');
              }}
            >
              另存为
            </button>
            {naming && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!workspace.saveAs(name)) {
                    setError('请输入不重复的名称（1—40 字，最多 20 个自定义工作区）。');
                    return;
                  }
                  setNaming(false);
                  setMessage('新工作区已保存');
                  close();
                }}
              >
                <label>
                  工作区名称
                  <input
                    autoFocus
                    value={name}
                    maxLength={40}
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
                <button type="submit">创建工作区</button>
                {error && <p role="alert">{error}</p>}
              </form>
            )}
            <button
              type="button"
              onClick={() => {
                workspace.reset();
                setNaming(false);
                setMessage('已重置当前布局');
                close();
              }}
            >
              重置当前布局
            </button>
            <p className="workspace-menu-note">
              {builtin ? '重置为内置默认布局' : '重置为此工作区保存的布局'}
            </p>
          </>
        )}
      </WorkspacePopover>
      <span className="workspace-announcement" role="status">
        {message}
      </span>
    </div>
  );
}
