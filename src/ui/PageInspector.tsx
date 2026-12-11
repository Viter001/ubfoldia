import {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useOptimistic,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { Command, Page, PageTransition, Project } from '../core/project';
import { DEFAULT_AUTO_NEXT_DELAY } from '../core/page-presentation';
import { Field } from './RibbonControls';
import { PageBackgroundFields } from './PageBackgroundFields';
import { TransitionNumberInput, TransitionPresetPicker } from './TransitionPresetPicker';

type PagePatch = Extract<Command, { type: 'page.patch' }>['patch'];

/**
 * Multi-page reuse dialog: selecting pages never touches the project; only the
 * confirm button issues one atomic `pages.patch` through the shared command path.
 */
export function TransitionApplyDialog({
  pages,
  currentPageId,
  onCancel,
  onConfirm,
}: {
  pages: Page[];
  currentPageId: string;
  onCancel: () => void;
  onConfirm: (pageIds: string[]) => void;
}) {
  const candidates = useMemo(
    () => pages.filter((page) => page.id !== currentPageId),
    [pages, currentPageId],
  );
  const [selected, setSelected] = useState<string[]>([]);
  const validSelected = useMemo(() => {
    const ids = new Set(candidates.map((candidate) => candidate.id));
    return selected.filter((id) => ids.has(id));
  }, [candidates, selected]);
  const firstRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const target = firstRef.current ?? cancelRef.current;
    target?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onCancel]);

  function toggle(pageId: string, checked: boolean) {
    setSelected((current) =>
      checked
        ? current.includes(pageId)
          ? current
          : [...current, pageId]
        : current.filter((id) => id !== pageId),
    );
  }

  function trapFocus(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Tab') return;
    const nodes = event.currentTarget.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), [href]',
    );
    if (!nodes.length) return;
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  const dialog = (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        className="modal transition-apply-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="复用到指定页面"
        data-testid="transition-apply-dialog"
        onKeyDown={trapFocus}
      >
        <h2>复用到指定页面</h2>
        <p className="help">
          当前页参数已经提交；勾选其它页面后确认，将这套转场一次写入并作为单步撤销。
        </p>
        <div className="row transition-apply-tools">
          <button
            type="button"
            disabled={!candidates.length}
            onClick={() => setSelected(candidates.map((candidate) => candidate.id))}
          >
            全选
          </button>
          <button type="button" disabled={!validSelected.length} onClick={() => setSelected([])}>
            取消全选
          </button>
          <span className="muted">已选 {validSelected.length} 页 · 当前页不在可选目标内</span>
        </div>
        <ul className="transition-apply-list">
          {candidates.map((candidate, index) => (
            <li key={candidate.id}>
              <label>
                <input
                  ref={index === 0 ? firstRef : undefined}
                  type="checkbox"
                  aria-label={candidate.name}
                  checked={validSelected.includes(candidate.id)}
                  onChange={(event) => toggle(candidate.id, event.target.checked)}
                />
                <span>{candidate.name}</span>
              </label>
            </li>
          ))}
        </ul>
        {!candidates.length && <p className="empty-note">当前工程没有其它页面可复用。</p>}
        <div className="row end">
          <button ref={cancelRef} type="button" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            data-testid="transition-apply-confirm"
            disabled={!validSelected.length || !candidates.length}
            onClick={() => onConfirm(validSelected)}
          >
            确认复用到 {validSelected.length} 页
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(dialog, document.body) : dialog;
}

/**
 * Right inspector: the single 「页面与转场」 tab. Page name stays the everyday
 * path; background, the shared transition template picker and the end behavior
 * all write through the existing page.patch / pages.patch commands.
 */
export function PageInspector({
  project,
  page,
  missing,
  onCommand,
}: {
  project: Project;
  page: Page;
  missing?: string[];
  onCommand: (command: Command) => void | Promise<unknown>;
}) {
  const [applyValue, setApplyValue] = useState<PageTransition | null>(null);
  const [transition, previewTransition] = useOptimistic(page.transition);
  const [backgroundStyle, previewBackground] = useOptimistic(page.backgroundStyle);
  const rootRef = useRef<HTMLElement>(null);

  const patch = (next: PagePatch) =>
    onCommand({ type: 'page.patch', pageId: page.id, patch: next });

  function editTransition(transition: PageTransition) {
    startTransition(async () => {
      previewTransition(transition);
      await patch({ transition });
    });
  }

  function editBackground(next: Pick<PagePatch, 'backgroundStyle'>) {
    startTransition(async () => {
      previewBackground(next.backgroundStyle);
      await patch(next);
    });
  }

  const endMode = page.endBehavior?.mode ?? 'hold';
  const shownDelay = page.endBehavior?.delay ?? DEFAULT_AUTO_NEXT_DELAY;

  function changeEndMode(mode: 'hold' | 'auto-next') {
    const delay = mode === 'auto-next' ? shownDelay : page.endBehavior?.delay;
    patch({ endBehavior: { mode, ...(delay === undefined ? {} : { delay }) } });
  }

  function commitDelay(delay: number) {
    patch({ endBehavior: { mode: 'auto-next', delay } });
  }

  const closeApply = useCallback(() => {
    setApplyValue(null);
    // Restore focus to the trigger that lives inside the shared picker.
    window.setTimeout(() => {
      rootRef.current
        ?.querySelector<HTMLButtonElement>('[data-testid="transition-apply"]')
        ?.focus();
    }, 0);
  }, []);

  function confirmApply(pageIds: string[]) {
    if (!applyValue || !pageIds.length) return;
    onCommand({
      type: 'pages.patch',
      pageIds,
      patch: { transition: applyValue },
    });
    closeApply();
  }

  return (
    <aside className="inspector" data-testid="page-inspector" ref={rootRef}>
      <div className="panel-title">页面与转场</div>
      <Field label="页面名称" value={page.name} onChange={(name) => patch({ name })} />

      <div className="section-heading">
        <strong>页面背景</strong>
      </div>
      <PageBackgroundFields
        project={project}
        page={{ ...page, backgroundStyle }}
        missing={missing}
        onPatch={editBackground}
      />

      <div className="section-heading">
        <strong>进入本页转场</strong>
      </div>
      <TransitionPresetPicker
        value={transition}
        onChange={editTransition}
        onApplyToSelected={(transition) => setApplyValue(transition)}
        preview={{ project, page: { ...page, backgroundStyle }, missing }}
      />

      <div className="section-heading">
        <strong>页尾行为</strong>
      </div>
      <label className="field">
        <span>播完后</span>
        <select
          data-testid="page-end-mode"
          value={endMode}
          onChange={(event) => changeEndMode(event.target.value as 'hold' | 'auto-next')}
        >
          <option value="hold">保持末帧（等待读者翻页）</option>
          <option value="auto-next">自动翻至唯一出口</option>
        </select>
      </label>
      {endMode === 'auto-next' && (
        <>
          <label className="field">
            <span>延时（秒）</span>
            <TransitionNumberInput
              value={shownDelay}
              min={0}
              max={30}
              step={0.1}
              testId="page-end-delay"
              onCommit={commitDelay}
            />
          </label>
          <p className="help">
            播完后等待该延时，再自动触发当前唯一可用出口；无出口或多出口时保持末帧。
          </p>
        </>
      )}

      {applyValue && (
        <TransitionApplyDialog
          pages={project.pages}
          currentPageId={page.id}
          onCancel={closeApply}
          onConfirm={confirmApply}
        />
      )}
    </aside>
  );
}
