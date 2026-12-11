import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import {
  PAGE_TRANSITION_DIRECTIONS,
  PAGE_TRANSITION_TYPES,
  type KeyframeEasing,
  type Page,
  type PageTransition,
  type PageTransitionType,
  type Project,
} from '../core/project';
import { isPageTransitionActive } from '../core/page-presentation';
import { PageTransitionFrame } from '../player/PageTransitionFrame';
import { pageFlowPrevChoices } from './PageFlowNav';
import { Scene } from './Scene';

/** Drag payload the future flow-card assembly can read without a second store. */
export const PAGE_TRANSITION_DRAG_MIME = 'application/x-ubfoldia-page-transition';

export const PAGE_TRANSITION_PRESET_LABELS: Record<PageTransitionType, string> = {
  none: '无',
  fade: '淡入',
  'fade-black': '黑场',
  'fade-white': '白场',
  push: '推入',
  cover: '覆盖',
  reveal: '揭开',
  wipe: '擦除',
  zoom: '缩放',
};

const PRESET_GLYPHS: Record<PageTransitionType, string> = {
  none: '＝',
  fade: '◐',
  'fade-black': '●',
  'fade-white': '○',
  push: '⇥',
  cover: '▣',
  reveal: '◧',
  wipe: '▤',
  zoom: '⊕',
};

const PRESET_HINTS: Record<PageTransitionType, string> = {
  none: '瞬切，不播放转场',
  fade: '新旧两页交叉淡入淡出',
  'fade-black': '经黑场过渡，电影幕间感',
  'fade-white': '经白场过渡，回忆/梦境感',
  push: '新页把旧页一起推出画面',
  cover: '新页滑盖在旧页上方',
  reveal: '旧页滑走，露出下方新页',
  wipe: '方向擦除，边缘线扫过切页',
  zoom: '新页从镜头推进入场',
};

const DIRECTION_LABELS: Record<(typeof PAGE_TRANSITION_DIRECTIONS)[number], string> = {
  left: '向左',
  right: '向右',
  up: '向上',
  down: '向下',
};

type TransitionDirection = (typeof PAGE_TRANSITION_DIRECTIONS)[number];

const EASING_OPTIONS: ReadonlyArray<{ value: KeyframeEasing; label: string }> = [
  { value: 'linear', label: '线性' },
  { value: 'ease-in', label: '渐入' },
  { value: 'ease-out', label: '渐出' },
  { value: 'ease-in-out', label: '柔和缓出' },
];

const LEGACY_EASING_LABELS: Partial<Record<KeyframeEasing, string>> = {
  hold: '定格（兼容回退）',
  bezier: '贝塞尔（兼容回退）',
};

/** Templates that actually consume a direction; other presets keep theirs untouched. */
export const PAGE_TRANSITION_DIRECTIONAL: ReadonlySet<PageTransitionType> = new Set([
  'push',
  'cover',
  'reveal',
  'wipe',
]);

export function transitionSupportsDirection(type: PageTransitionType): boolean {
  return PAGE_TRANSITION_DIRECTIONAL.has(type);
}

/** Pick a template without dropping unrelated, still-valid fields. */
export function transitionPresetType(
  value: PageTransition,
  type: PageTransitionType,
): PageTransition {
  const next: PageTransition = { ...value, type };
  // A legacy `enabled: false` page must actually play once the author picks a real template.
  if (type !== 'none' && value.enabled === false) next.enabled = true;
  return next;
}

export function transitionPresetDirection(
  value: PageTransition,
  direction: TransitionDirection,
): PageTransition {
  return { ...value, direction };
}

export function transitionPresetEasing(
  value: PageTransition,
  easing: KeyframeEasing,
): PageTransition {
  return { ...value, easing };
}

export function transitionPresetEnabled(value: PageTransition, enabled: boolean): PageTransition {
  return { ...value, enabled };
}

/** One shared number input: commits on blur/Enter only, clamps to the schema range. */
export function TransitionNumberInput({
  value,
  min,
  max,
  step = 0.1,
  testId,
  ariaLabel,
  disabled,
  onCommit,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  testId?: string;
  ariaLabel?: string;
  disabled?: boolean;
  onCommit: (value: number) => void;
}) {
  const stepDecimals = String(step).includes('.') ? String(step).split('.')[1].length : 0;
  const roundToStep = (next: number) => {
    const factor = 10 ** Math.max(stepDecimals, 2);
    return Math.round(Math.min(max, Math.max(min, next)) * factor) / factor;
  };
  function beginScrub(event: ReactPointerEvent<HTMLInputElement>) {
    if (disabled || event.button !== 0) return;
    const input = event.currentTarget;
    if (input.ownerDocument.activeElement === input) return;
    const win = input.ownerDocument.defaultView ?? window;
    const startX = event.clientX;
    const origin = value;
    let scrubbed = false;
    let latest = origin;
    const move = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      if (!scrubbed && Math.abs(dx) < 3) return;
      if (!scrubbed) {
        scrubbed = true;
        input.blur();
      }
      const multiplier = moveEvent.shiftKey ? 10 : moveEvent.altKey ? 0.1 : 1;
      latest = roundToStep(origin + dx * step * 0.5 * multiplier);
      input.value = String(latest);
    };
    const cleanup = () => {
      win.removeEventListener('pointermove', move);
      win.removeEventListener('pointerup', end);
      win.removeEventListener('pointercancel', cancel);
    };
    const end = () => {
      cleanup();
      if (scrubbed && latest !== origin) onCommit(latest);
    };
    const cancel = () => {
      cleanup();
      if (scrubbed) input.value = String(origin);
    };
    win.addEventListener('pointermove', move);
    win.addEventListener('pointerup', end);
    win.addEventListener('pointercancel', cancel);
  }
  return (
    <input
      key={String(value)}
      type="number"
      data-testid={testId}
      aria-label={ariaLabel}
      defaultValue={value}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      onPointerDown={beginScrub}
      onBlur={(event) => {
        const raw = event.target.value.trim();
        const parsed = Number(raw);
        if (!raw || !Number.isFinite(parsed)) {
          event.target.value = String(value);
          return;
        }
        const next = Math.min(max, Math.max(min, parsed));
        event.target.value = String(next);
        if (next !== value) onCommit(next);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
    />
  );
}

function TransitionDurationField({
  value,
  onChange,
  testId,
}: {
  value: number;
  onChange: (value: number) => void;
  testId?: string;
}) {
  return (
    <label className="field">
      <span>时长（秒）</span>
      <TransitionNumberInput
        value={value}
        min={0.05}
        max={5}
        step={0.05}
        testId={testId}
        onCommit={onChange}
      />
    </label>
  );
}

export type TransitionPreviewContext = {
  project: Project;
  page: Page;
  /** Missing physical asset ids forwarded to the preview Scene. */
  missing?: string[];
  /** Defaults to the real project aspect ratio. */
  aspectRatio?: number;
};

export type TransitionPresetPickerProps = {
  value: PageTransition;
  onChange: (value: PageTransition) => void;
  onApplyToSelected?: (value: PageTransition) => void;
  /** Custom label for the apply button (e.g. Flow batch sidebar). */
  applyLabel?: string;
  draggablePayload?: boolean;
  /** Compact single-select form used by the flow batch sidebar. */
  compact?: boolean;
  /** Real two-page scene preview; omit for a pure parameter editor. */
  preview?: TransitionPreviewContext;
  children?: ReactNode;
  className?: string;
};

/**
 * The single reusable 「页面与转场」 template picker (M4.1). Both the page
 * inspector and the flow batch sidebar mount this component; only the page
 * inspector supplies a preview context and the multi-page apply callback.
 */
export function TransitionPresetPicker({
  value,
  onChange,
  onApplyToSelected,
  applyLabel = '复用到指定页面…',
  draggablePayload = false,
  compact = false,
  preview,
  children,
  className,
}: TransitionPresetPickerProps) {
  const [previewing, setPreviewing] = useState(false);
  const [progress, setProgress] = useState(0);
  const rafRef = useRef<number | null>(null);
  const hideRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    if (hideRef.current !== null) window.clearTimeout(hideRef.current);
    hideRef.current = null;
  }, []);

  const stopPreview = useCallback(() => {
    clearTimers();
    setPreviewing(false);
    setProgress(0);
  }, [clearTimers]);

  const previewPageId = preview?.page.id ?? '';
  useEffect(() => {
    // Any committed change or page switch invalidates a running preview.
    stopPreview();
  }, [
    previewPageId,
    value.type,
    value.duration,
    value.direction,
    value.easing,
    value.enabled,
    stopPreview,
  ]);

  useEffect(
    () => () => {
      clearTimers();
    },
    [clearTimers],
  );

  function startPreview() {
    if (!preview) return;
    clearTimers();
    setPreviewing(true);
    setProgress(0);
    const durationMs = Math.max(50, Math.round(value.duration * 1000));
    let started: number | null = null;
    const tick = (now: number) => {
      if (started === null) started = now;
      const next = Math.min(1, (now - started) / durationMs);
      setProgress(next);
      if (next < 1) {
        rafRef.current = requestAnimationFrame(tick);
        return;
      }
      rafRef.current = null;
      // Hold the final frame briefly, then return the box to a still scene.
      hideRef.current = window.setTimeout(() => {
        hideRef.current = null;
        setPreviewing(false);
        setProgress(0);
      }, 320);
    };
    rafRef.current = requestAnimationFrame(tick);
  }

  const upstream = useMemo(() => {
    if (!preview) return null;
    const choice = pageFlowPrevChoices(preview.project, preview.page)[0];
    if (!choice) return null;
    return preview.project.pages.find((candidate) => candidate.id === choice.pageId) ?? null;
  }, [preview]);

  const aspectRatio = preview
    ? (preview.aspectRatio ??
      (preview.project.height > 0 ? preview.project.width / preview.project.height : 16 / 9))
    : undefined;

  const direction = value.direction ?? 'left';
  const supportsDirection = transitionSupportsDirection(value.type);
  const easing = value.easing ?? 'ease-in-out';
  const easingOptions = useMemo(() => {
    const legacyLabel = LEGACY_EASING_LABELS[easing];
    if (!legacyLabel) return EASING_OPTIONS;
    return [...EASING_OPTIONS, { value: easing, label: legacyLabel }];
  }, [easing]);
  const enabled = value.enabled !== false;

  function dragPayload(event: DragEvent<HTMLDivElement>) {
    event.dataTransfer.setData(PAGE_TRANSITION_DRAG_MIME, JSON.stringify(value));
    event.dataTransfer.setData('text/plain', JSON.stringify(value));
    event.dataTransfer.effectAllowed = 'copy';
  }

  const previewScene = preview ? (
    <div
      className="transition-preview"
      data-testid="transition-preview-stage"
      role="img"
      aria-label={`转场预览：${PAGE_TRANSITION_PRESET_LABELS[value.type]}，${value.duration} 秒`}
    >
      <PageTransitionFrame
        transition={value}
        progress={previewing ? progress : 0}
        aspectRatio={aspectRatio}
        incomingPageId={preview.page.id}
        outgoingPageId={upstream?.id}
        incoming={
          <Scene
            project={preview.project}
            page={preview.page}
            missing={preview.missing}
            exposeLayerIds={false}
          />
        }
        outgoing={
          previewing ? (
            upstream ? (
              <Scene
                project={preview.project}
                page={upstream}
                missing={preview.missing}
                exposeLayerIds={false}
              />
            ) : (
              <div className="transition-preview-placeholder">
                <span>上游占位幕</span>
                <small>本页之前没有已连接的页面</small>
              </div>
            )
          ) : undefined
        }
      />
    </div>
  ) : null;

  return (
    <div
      className={
        'transition-picker' + (compact ? ' compact' : '') + (className ? ' ' + className : '')
      }
      data-testid="transition-preset-picker"
      data-transition-type={value.type}
    >
      {compact ? (
        <label className="field">
          <span>转场效果</span>
          <select
            aria-label="批量转场效果"
            value={value.type}
            onChange={(event) =>
              onChange(transitionPresetType(value, event.target.value as PageTransitionType))
            }
          >
            {PAGE_TRANSITION_TYPES.map((type) => (
              <option key={type} value={type}>
                {PAGE_TRANSITION_PRESET_LABELS[type]}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <div className="transition-presets" role="group" aria-label="转场模板">
          {PAGE_TRANSITION_TYPES.map((type) => (
            <button
              key={type}
              type="button"
              className="transition-preset"
              data-testid={`transition-preset-${type}`}
              data-transition-preset={type}
              aria-pressed={value.type === type}
              title={`${PAGE_TRANSITION_PRESET_LABELS[type]}：${PRESET_HINTS[type]}`}
              onClick={() => onChange(transitionPresetType(value, type))}
            >
              <span className="transition-preset-glyph" aria-hidden="true">
                {PRESET_GLYPHS[type]}
              </span>
              <span className="transition-preset-label">{PAGE_TRANSITION_PRESET_LABELS[type]}</span>
            </button>
          ))}
        </div>
      )}

      <div className="transition-fields">
        <TransitionDurationField
          value={value.duration}
          testId={compact ? undefined : 'transition-duration'}
          onChange={(duration) => onChange({ ...value, duration })}
        />
        {supportsDirection && (
          <label className="field">
            <span>方向</span>
            <select
              data-testid={compact ? undefined : 'transition-direction'}
              aria-label={compact ? '批量转场方向' : '转场方向'}
              value={direction}
              onChange={(event) =>
                onChange(
                  transitionPresetDirection(value, event.target.value as TransitionDirection),
                )
              }
            >
              {PAGE_TRANSITION_DIRECTIONS.map((item) => (
                <option key={item} value={item}>
                  {DIRECTION_LABELS[item]}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field">
          <span>缓动</span>
          <select
            data-testid={compact ? undefined : 'transition-easing'}
            aria-label={compact ? '批量转场缓动' : '转场缓动'}
            value={easing}
            onChange={(event) =>
              onChange(transitionPresetEasing(value, event.target.value as KeyframeEasing))
            }
          >
            {easingOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        {(!compact || value.enabled !== undefined) && (
          <label className="field field-inline" title="关闭后保留模板参数，但本页不播放转场">
            <span>启用转场</span>
            <input
              type="checkbox"
              data-testid={compact ? undefined : 'transition-enabled'}
              aria-label={compact ? '批量启用转场' : undefined}
              checked={enabled}
              onChange={(event) => onChange(transitionPresetEnabled(value, event.target.checked))}
            />
          </label>
        )}
      </div>

      {preview && (
        <div className="transition-preview-wrap">
          {previewScene}
          <button
            type="button"
            className="full"
            data-testid="transition-preview"
            disabled={!isPageTransitionActive(value)}
            onClick={startPreview}
          >
            {previewing ? '重播转场' : '▶ 预览转场'}
          </button>
        </div>
      )}

      {draggablePayload && (
        <div
          className="transition-drag-handle"
          draggable
          data-testid="transition-drag-payload"
          title="拖到流程卡片即可复用该转场模块"
          onDragStart={dragPayload}
        >
          ⠿ 拖拽复用此模块
        </div>
      )}

      {onApplyToSelected && (
        <button
          type="button"
          className="full"
          data-testid="transition-apply"
          onClick={() => onApplyToSelected(value)}
        >
          {applyLabel}
        </button>
      )}

      {children}
    </div>
  );
}
