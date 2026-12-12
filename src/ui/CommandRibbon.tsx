import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Command, Layer, Page, Project } from '../core/project';
import type { CommandGroup, WorkspaceMode } from './interaction';
import { Icon } from './Icons';
import { PreviewMenu } from './PreviewMenu';
import { useShortcutHints } from './useShortcutHints';
import { ThemeMenu } from './ThemeMenu';
import type { ThemeId } from './themes';
import { PageFrameControls } from './PageFrameControls';
import { PageFlowNav, type PageFlowArrival } from './PageFlowNav';
import { StudioLayoutControls } from './StudioLayoutControls';
import type { WorkspaceController } from './useWorkspaceLayout';

export type CommandRibbonProps = {
  group?: CommandGroup;
  onGroup?: (group: CommandGroup) => void;
  mode: WorkspaceMode;
  page: Page | null;
  layer?: Layer | null;
  project: Project;
  canUndo: boolean;
  canRedo: boolean;
  onCommand?: (command: Command) => void;
  onNew: () => void;
  onOpen: () => void;
  onSave: () => void;
  onExport?: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onAddPage: () => void;
  onAddText: () => void;
  onAddImage: () => void;
  onImport: () => void;
  onImportFolder: () => void;
  /** Takes both import entry points out of action before the picker opens. */
  importBusy?: boolean;
  onPreview: (id: string | null) => void;
  onShowFlow: () => void;
  onShowStudio?: () => void;
  onShowPage: () => void;
  onShowInteraction?: () => void;
  onInteractionTool?: (tool: 'rect' | 'polygon' | 'beat') => void;
  /** In-memory route of the last real page-edit jump (page workspace only). */
  pageArrival?: PageFlowArrival | null;
  /** Switch pages inside the page workspace without touching project commands. */
  onNavigatePage?: (pageId: string, arrival: PageFlowArrival | null) => void;
  /** 「素材处理」顶栏动作：新建处理稿 / 外部程序编辑 / 发布到素材库。 */
  onNewDoc?: () => void;
  onExternalEdit?: () => void;
  onPublish?: () => void;
  studioDirty?: boolean;
  onFit: () => void;
  onArrange?: () => void;
  defaultCollapsed?: boolean;
  workspaceControls?: ReactNode;
  /** Page H-frame controller; the 「面板」 menu uses it for region hide/restore. */
  workspace?: WorkspaceController;
  theme?: ThemeId;
  onTheme?: (theme: ThemeId) => void;
};

type ToolbarMenu = 'file' | 'panels' | null;

/**
 * Scheme 2 single-row studio toolbar: compact file/panel popovers on the left,
 * mode-contextual action icons in the center-left, context breadcrumb, and
 * segmented mode switch + preview + settings + workspace on the right.
 */
export function CommandRibbon({
  mode,
  page,
  project,
  canUndo,
  canRedo,
  onNew,
  onOpen,
  onSave,
  onExport,
  onUndo,
  onRedo,
  onAddPage,
  onAddText,
  onAddImage,
  onImport,
  onImportFolder,
  importBusy = false,
  onPreview,
  onShowFlow,
  onShowStudio,
  onShowPage,
  onShowInteraction,
  onInteractionTool,
  pageArrival,
  onNavigatePage,
  onNewDoc,
  onExternalEdit,
  onPublish,
  studioDirty = false,
  onFit,
  onArrange,
  workspaceControls,
  workspace,
  theme,
  onTheme,
}: CommandRibbonProps) {
  const hints = useShortcutHints();
  const [openMenu, setOpenMenu] = useState<ToolbarMenu>(null);
  const menusRef = useRef<HTMLDivElement>(null);
  const fileTriggerRef = useRef<HTMLButtonElement>(null);
  const panelsTriggerRef = useRef<HTMLButtonElement>(null);

  const closeMenu = useCallback(
    (restoreFocus = false) => {
      const previous = openMenu;
      setOpenMenu(null);
      if (!restoreFocus) return;
      if (previous === 'file') fileTriggerRef.current?.focus();
      if (previous === 'panels') panelsTriggerRef.current?.focus();
    },
    [openMenu],
  );

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!menusRef.current?.contains(event.target as Node)) setOpenMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [openMenu, closeMenu]);

  function runFileAction(action: () => void) {
    setOpenMenu(null);
    action();
  }

  return (
    <div className={`workspace-toolbar${mode === 'interaction' ? ' interaction-toolbar' : ''}`}>
      <div className="toolbar-left">
        <div ref={menusRef} className="toolbar-menus" role="menubar" aria-label="主菜单">
          <div className="toolbar-menu-anchor">
            <button
              ref={fileTriggerRef}
              type="button"
              className={`toolbar-menu-trigger${openMenu === 'file' ? ' active' : ''}`}
              aria-haspopup="menu"
              aria-expanded={openMenu === 'file'}
              onClick={() => setOpenMenu((prev) => (prev === 'file' ? null : 'file'))}
            >
              <span>文件</span>
              <Icon name="chevron-down" size={11} />
            </button>
            {openMenu === 'file' && (
              <div className="toolbar-dropdown" role="menu" aria-label="文件菜单">
                <button
                  type="button"
                  role="menuitem"
                  className="toolbar-dropdown-item"
                  onClick={() => runFileAction(onNew)}
                  {...hints.button('global.new', '新建工程')}
                >
                  <span className="toolbar-dropdown-label">
                    <Icon name="plus" size={13} />
                    <span>新建</span>
                  </span>
                  <kbd aria-hidden="true">{hints.keys('global.new')}</kbd>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="toolbar-dropdown-item"
                  onClick={() => runFileAction(onOpen)}
                  {...hints.button('global.open', '打开工程')}
                >
                  <span className="toolbar-dropdown-label">
                    <Icon name="folder" size={13} />
                    <span>打开</span>
                  </span>
                  <kbd aria-hidden="true">{hints.keys('global.open')}</kbd>
                </button>
                <div className="toolbar-dropdown-sep" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  className="toolbar-dropdown-item"
                  {...hints.button('global.save', '保存工程')}
                  onClick={() => runFileAction(onSave)}
                >
                  <span className="toolbar-dropdown-label">
                    <Icon name="save" size={13} />
                    <span>保存</span>
                  </span>
                  <kbd aria-hidden="true">{hints.keys('global.save')}</kbd>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="toolbar-dropdown-item"
                  disabled={!onExport || !project}
                  onClick={() => onExport && runFileAction(onExport)}
                >
                  <span className="toolbar-dropdown-label">
                    <Icon name="arrow-up-right" size={13} />
                    <span>导出作品…</span>
                  </span>
                </button>
              </div>
            )}
          </div>

          {mode !== 'interaction' && (
            <div className="toolbar-menu-anchor">
              <button
                ref={panelsTriggerRef}
                type="button"
                className={`toolbar-menu-trigger${openMenu === 'panels' ? ' active' : ''}`}
                aria-haspopup="dialog"
                aria-expanded={openMenu === 'panels'}
                onClick={() => setOpenMenu((prev) => (prev === 'panels' ? null : 'panels'))}
              >
                <span>面板</span>
                <Icon name="chevron-down" size={11} />
              </button>
              {openMenu === 'panels' && (
                <div
                  className="toolbar-dropdown toolbar-panels-popover"
                  role="dialog"
                  aria-label="面板分区"
                >
                  {workspace ? (
                    mode === 'studio' ? (
                      <StudioLayoutControls workspace={workspace} />
                    ) : (
                      <PageFrameControls workspace={workspace} mode={mode} />
                    )
                  ) : (
                    <small className="muted">页面分区控制不可用</small>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <span className="toolbar-sep" aria-hidden="true" />

        <div className="command-tools" role="toolbar" aria-label="常用工具">
          <button
            type="button"
            className="toolbar-btn icon-only"
            disabled={!canUndo}
            aria-label="撤销"
            {...hints.button('global.undo', '撤销')}
            onClick={onUndo}
          >
            <Icon name="undo" size={14} />
          </button>
          <button
            type="button"
            className="toolbar-btn icon-only"
            disabled={!canRedo}
            aria-label="重做"
            {...hints.button('global.redo', '重做')}
            onClick={onRedo}
          >
            <Icon name="redo" size={14} />
          </button>

          <span className="toolbar-sep" aria-hidden="true" />

          {mode === 'flow' ? (
            <>
              <button
                type="button"
                className="toolbar-btn accent-soft"
                onClick={onAddPage}
                title="新增故事页面"
              >
                <Icon name="plus" size={13} />
                <span>新增页面</span>
              </button>
              <button
                type="button"
                className="toolbar-btn"
                disabled={!onArrange}
                onClick={onArrange}
                title="按层级整理卡片排序"
              >
                <Icon name="layout" size={13} />
                <span>整理排序</span>
              </button>
              <button
                type="button"
                className="toolbar-btn"
                onClick={onFit}
                title="缩放视口以适应全部卡片"
              >
                <Icon name="maximize-2" size={13} />
                <span>适应画布</span>
              </button>
            </>
          ) : mode === 'studio' ? (
            <>
              <button
                type="button"
                className="toolbar-btn accent-soft"
                onClick={onNewDoc}
                aria-label="新建处理稿"
                title="新建一份静态素材处理稿"
              >
                <Icon name="plus" size={13} />
                <span>新建处理稿</span>
              </button>
              <button
                type="button"
                className="toolbar-btn studio-compact-action"
                onClick={onExternalEdit}
                aria-label="外部编辑"
                title="用外部程序打开当前图片的源文件并监听保存"
              >
                <Icon name="arrow-up-right" size={13} />
                <span>外部编辑</span>
              </button>
              <button
                type="button"
                className="toolbar-btn subtle studio-compact-action"
                onClick={onPublish}
                aria-label="发布到素材库"
                title="把当前处理稿发布或更新到素材库"
              >
                <Icon name="image" size={13} />
                <span>发布到素材库</span>
              </button>
            </>
          ) : mode === 'interaction' ? (
            <>
              {onInteractionTool &&
                (
                  [
                    ['rect', '矩形热区'],
                    ['polygon', '多边形热区'],
                    ['beat', '对白节拍'],
                  ] as const
                ).map(([tool, label]) => (
                  <button
                    className="toolbar-btn"
                    type="button"
                    key={tool}
                    onClick={() => onInteractionTool(tool)}
                  >
                    ＋ {label}
                  </button>
                ))}
            </>
          ) : (
            <>
              <button
                type="button"
                className="toolbar-btn subtle"
                disabled={!page}
                onClick={onAddText}
                title="在播放头位置添加文字图层"
              >
                <Icon name="type" size={13} />
                <span>添加文字</span>
              </button>
              <button
                type="button"
                className="toolbar-btn subtle"
                disabled={!page}
                onClick={onAddImage}
                title="从素材库添加图片图层"
              >
                <Icon name="image" size={13} />
                <span>添加图片</span>
              </button>
            </>
          )}

          <span className="toolbar-sep" aria-hidden="true" />

          <button
            type="button"
            className="toolbar-btn"
            disabled={importBusy}
            aria-label="导入素材"
            title={importBusy ? '导入进行中，请等待本次导入完成' : '导入图片或音频素材'}
            onClick={onImport}
          >
            <Icon name="upload" size={13} />
            <span>导入素材</span>
          </button>
          {mode !== 'interaction' && (
            <button
              type="button"
              className="toolbar-btn"
              disabled={importBusy}
              aria-label="导入文件夹"
              title={importBusy ? '导入进行中，请等待本次导入完成' : '递归导入素材文件夹'}
              onClick={onImportFolder}
            >
              <Icon name="folder-plus" size={13} />
              <span>导入文件夹</span>
            </button>
          )}
        </div>
      </div>

      <div className="workspace-context">
        {mode === 'page' && page ? (
          <>
            <button
              type="button"
              className="toolbar-btn page-flow-return"
              aria-label="返回流程"
              title="返回流程"
              onClick={onShowFlow}
            >
              <Icon name="arrow-left" size={13} />
              <span>返回流程</span>
            </button>
            <span className="toolbar-sep" aria-hidden="true" />
            {onNavigatePage ? (
              <PageFlowNav
                project={project}
                page={page}
                arrival={pageArrival}
                onNavigate={onNavigatePage}
              />
            ) : (
              <strong title={page.name}>{page.name}</strong>
            )}
          </>
        ) : mode === 'interaction' ? (
          <strong title={page?.name}>{page?.name}</strong>
        ) : mode === 'studio' ? (
          <>
            <button type="button" className="toolbar-btn" onClick={onShowFlow}>
              <Icon name="arrow-left" size={13} />
              <span>返回流程</span>
            </button>
            <span className="toolbar-sep" aria-hidden="true" />
            <strong>素材处理</strong>
            <span className="pill" aria-live="polite">
              {studioDirty ? '未保存' : '已保存'}
            </span>
          </>
        ) : (
          <>
            <strong>流程工作区</strong>
            <span className="pill">{project.pages.length} 个页面</span>
          </>
        )}
      </div>

      <div className="workspace-actions">
        <div className="workspace-switch" role="group" aria-label="工作区切换">
          <button
            type="button"
            className={mode === 'flow' ? 'active' : ''}
            aria-label="流程编排"
            title="流程编排"
            aria-pressed={mode === 'flow'}
            onClick={onShowFlow}
          >
            <Icon name="git-branch" size={13} />
            <span>流程编排</span>
          </button>
          <button
            type="button"
            className={mode === 'studio' ? 'active' : ''}
            aria-label="素材处理"
            title="素材处理"
            aria-pressed={mode === 'studio'}
            onClick={onShowStudio}
          >
            <Icon name="palette" size={13} />
            <span>素材处理</span>
          </button>
          <button
            type="button"
            className={mode === 'page' ? 'active' : ''}
            aria-label="页面编辑"
            title="页面编辑"
            aria-pressed={mode === 'page'}
            disabled={!page}
            onClick={onShowPage}
          >
            <Icon name="file-edit" size={13} />
            <span>页面编辑</span>
          </button>
          {onShowInteraction && (
            <button
              type="button"
              className={mode === 'interaction' ? 'active' : ''}
              aria-label="交互设计"
              title="交互设计"
              aria-pressed={mode === 'interaction'}
              disabled={!project.pages.length}
              onClick={onShowInteraction}
            >
              <Icon name="sparkles" size={13} />
              <span>交互设计</span>
            </button>
          )}
        </div>
        <PreviewMenu
          startPageId={project.startPageId}
          currentPageId={page?.id ?? null}
          onPreview={onPreview}
        />
        {theme && onTheme && <ThemeMenu theme={theme} onTheme={onTheme} />}
        {workspaceControls}
      </div>
    </div>
  );
}
