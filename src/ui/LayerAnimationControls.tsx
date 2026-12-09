import { useState } from 'react';
import type {
  CubicBezier,
  KeyframeEasing,
  Layer,
  LayerPatch,
  LayerPresetAnimation,
} from '../core/project';
import type { LayerAnimationDirection, LayerAnimationPresetId } from '../core/layer-animation';
import {
  LAYER_ANIMATION_FALLBACK_HEIGHT,
  LAYER_ANIMATION_FALLBACK_WIDTH,
  LAYER_ANIMATION_MAX_DURATION,
  LAYER_ANIMATION_MIN_DURATION,
  LAYER_ANIMATION_PRESET_DEFAULTS,
  clampLayerAnimationDuration,
  getLayerAnimation,
  getLayerAnimationWindows,
  isTextAnimationPreset,
  layerAnimationEasing,
} from '../core/layer-animation';
import { PRESET_BEZIER } from '../core/effects';
import { formatNumber, ScrubInput } from './ScrubInput';

/**
 * PPT 风格「进场动画 / 出场动画」快捷层 + 同组深调（text-and-motion §3）。
 *
 * 快捷层：每相位一张卡片网格，点一次只发一条 `layer.patch` 到该相位；旧工程
 * 的 `layer.effect` 淡入由核心 `getLayerAnimation` 映射进来，任意进场编辑都会
 * 真正写入 `enterAnimation`，旧字段由 `applyLayerPatch` 在同一事务里归位。
 *
 * 深调：只呈现当前预设实际消费的参数（distance / scaleFrom / damping /
 * angleFrom / easing / bezier / 文字出现类型与 softness），数字提交与 Esc 取消
 * 复用 `ScrubInput`，因此无实际改动不会产生空命令。
 */
export type AnimationPhase = 'enter' | 'exit';
export const ANIMATION_PHASES: readonly AnimationPhase[] = ['enter', 'exit'];
export const ANIMATION_PHASE_LABELS: Record<AnimationPhase, string> = {
  enter: '进场动画',
  exit: '出场动画',
};

type ActivePreset = Exclude<LayerAnimationPresetId, 'none'>;

export type AnimationPresetCard = {
  preset: LayerAnimationPresetId;
  label: string;
  textOnly: boolean;
};

const CARD_ORDER: readonly ActivePreset[] = [
  'fade',
  'float',
  'fly',
  'zoom',
  'pop',
  'wipe',
  'typewriter',
  'text-fade-char',
  'text-line',
];
/** 进场 / 出场卡片文案；两边同名卡片靠所在相位区分。 */
const CARD_LABELS: Record<ActivePreset, readonly [string, string]> = {
  fade: ['淡入', '淡出'],
  float: ['浮入', '浮出'],
  fly: ['飞入', '飞出'],
  zoom: ['缩放', '缩放'],
  pop: ['弹入', '弹出'],
  wipe: ['擦除', '擦除'],
  typewriter: ['逐字浮现', '逐字浮现'],
  'text-fade-char': ['逐字淡入', '逐字淡入'],
  'text-line': ['逐行浮现', '逐行浮现'],
};

function cardsFor(phase: AnimationPhase): readonly AnimationPresetCard[] {
  const labelIndex = phase === 'enter' ? 0 : 1;
  return [
    { preset: 'none', label: '无', textOnly: false },
    ...CARD_ORDER.map((preset) => ({
      preset,
      label: CARD_LABELS[preset][labelIndex],
      textOnly: isTextAnimationPreset(preset),
    })),
  ];
}

export const QUICK_PRESETS: Record<AnimationPhase, readonly AnimationPresetCard[]> = {
  enter: cardsFor('enter'),
  exit: cardsFor('exit'),
};

const DIRECTION_LABELS: Record<LayerAnimationDirection, string> = {
  up: '上',
  down: '下',
  left: '左',
  right: '右',
};
const DIRECTION_ORDER: readonly LayerAnimationDirection[] = ['up', 'down', 'left', 'right'];

/** 缓动菜单与关键帧菜单同源：五档 PR 预设 + 自定义贝塞尔。 */
export const ANIMATION_EASING_OPTIONS: Array<{ value: KeyframeEasing; label: string }> = [
  { value: 'linear', label: '线性 (Linear)' },
  { value: 'ease-in', label: '缓入 (Ease In)' },
  { value: 'ease-out', label: '缓出 (Ease Out)' },
  { value: 'ease-in-out', label: '缓入缓出 (Ease In Out)' },
  { value: 'hold', label: '定格 (Hold)' },
  { value: 'bezier', label: '自定义贝塞尔 (Bezier)' },
];

export function phaseAnimationField(phase: AnimationPhase): 'enterAnimation' | 'exitAnimation' {
  return phase === 'enter' ? 'enterAnimation' : 'exitAnimation';
}

function activePreset(animation: LayerPresetAnimation | null): ActivePreset | null {
  return animation && animation.preset !== 'none' ? animation.preset : null;
}

export function phasePresetLabel(phase: AnimationPhase, preset: LayerAnimationPresetId): string {
  return QUICK_PRESETS[phase].find((card) => card.preset === preset)?.label ?? '无';
}

export function presetSupportsDirection(preset: LayerAnimationPresetId): boolean {
  return preset === 'float' || preset === 'fly' || preset === 'wipe';
}

function presetSupportsDistance(preset: ActivePreset): boolean {
  return preset === 'float' || preset === 'fly';
}

function presetSupportsScale(preset: ActivePreset): boolean {
  return preset === 'zoom' || preset === 'pop';
}

function presetSupportsDamping(preset: ActivePreset): boolean {
  return preset === 'pop';
}

function presetSupportsTextTuning(preset: ActivePreset): boolean {
  return isTextAnimationPreset(preset);
}

/** 无画布尺寸时与 A 的回退一致：画布边长 + 图层边长。 */
export function autoFlyDistance(
  layer: Layer,
  direction: LayerAnimationDirection,
  stage?: { width: number; height: number },
): number {
  const horizontal = direction === 'left' || direction === 'right';
  const extent = stage
    ? horizontal
      ? stage.width
      : stage.height
    : horizontal
      ? LAYER_ANIMATION_FALLBACK_WIDTH
      : LAYER_ANIMATION_FALLBACK_HEIGHT;
  return Math.round(extent + (horizontal ? layer.width : layer.height));
}

/** 一键套用时的最小负载：预设默认时长/缓动，保留旁路态与同向运动语义。 */
export function buildPresetAnimation(
  phase: AnimationPhase,
  preset: ActivePreset,
  current: LayerPresetAnimation | null,
): LayerPresetAnimation {
  const defaults = LAYER_ANIMATION_PRESET_DEFAULTS[preset];
  const animation: LayerPresetAnimation = {
    preset,
    duration: defaults.duration,
    easing: defaults.easing,
  };
  if (current?.enabled === false) animation.enabled = false;
  if (presetSupportsDirection(preset)) {
    const carried =
      current && presetSupportsDirection(current.preset) ? current.direction : undefined;
    animation.direction = carried ?? defaults.direction;
  }
  return animation;
}

/**
 * 快捷卡片对应的补丁；返回 null 表示没有实际改动，调用方不得发命令。
 *
 * - 「无」在本来就没有动画时不写（不脏旧工程）；
 * - 已写入的新字段点同一张卡片保持深调参数（无空命令）；
 * - 旧 `fade` 映射出来的进场点「淡入」时，只把同一份配置搬进新字段。
 */
export function quickPresetPatch(
  layer: Layer,
  phase: AnimationPhase,
  preset: LayerAnimationPresetId,
): LayerPatch | null {
  if (isTextAnimationPreset(preset) && layer.type !== 'text') return null;
  const field = phaseAnimationField(phase);
  const stored = phase === 'enter' ? layer.enterAnimation : layer.exitAnimation;
  const current = getLayerAnimation(layer, phase);

  let next: LayerPresetAnimation | null;
  if (preset === 'none') {
    // Nothing effective to clear (absent or an explicit none): the card already
    // reads 未套用, so pressing it must not dirty the project.
    if (current === null || current.preset === 'none') return null;
    next = null;
  } else if (stored !== undefined) {
    if (current && current.preset === preset) return null;
    next = buildPresetAnimation(phase, preset, current);
  } else if (current && current.preset === preset) {
    next = { ...current };
  } else {
    next = buildPresetAnimation(phase, preset, current);
  }
  return phase === 'enter' ? { enterAnimation: next } : { exitAnimation: next };
}

/** 深调/时长提交；没有生效中的动画时返回 null，绝不落下假写入。 */
export function updateAnimationPatch(
  layer: Layer,
  phase: AnimationPhase,
  change: (animation: LayerPresetAnimation) => LayerPresetAnimation,
): LayerPatch | null {
  const current = getLayerAnimation(layer, phase);
  if (!current || current.preset === 'none') return null;
  const next = change(current);
  return phase === 'enter' ? { enterAnimation: next } : { exitAnimation: next };
}

export type LayerAnimationQuickProps = {
  layer: Layer;
  /** Real page playback duration used to place an open-tail exit window. */
  pageDuration: number;
  /** Project canvas extent for the auto fly distance hint. */
  stage: { width: number; height: number };
  timeToX: (seconds: number) => number;
  pxPerSecond: number;
  isNarrow: boolean;
  /** Locked layer/track: every control is disabled; the command layer also refuses. */
  disabled: boolean;
  onPatch: (patch: LayerPatch) => void;
};

/** 两相位快捷层 + 可折叠深调；放在效果控件属性树上方（设计允许的入口）。 */
export function LayerAnimationQuick({
  layer,
  pageDuration,
  stage,
  timeToX,
  pxPerSecond,
  isNarrow,
  disabled,
  onPatch,
}: LayerAnimationQuickProps) {
  const [openDeep, setOpenDeep] = useState<Record<AnimationPhase, boolean>>({
    enter: true,
    exit: true,
  });
  const windows = getLayerAnimationWindows(layer, pageDuration);

  function applyChange(
    phase: AnimationPhase,
    change: (animation: LayerPresetAnimation) => LayerPresetAnimation,
  ) {
    const patch = updateAnimationPatch(layer, phase, change);
    if (patch) onPatch(patch);
  }

  function renderPhase(phase: AnimationPhase) {
    const label = ANIMATION_PHASE_LABELS[phase];
    const current = getLayerAnimation(layer, phase);
    const preset = activePreset(current);
    const active = preset !== null;
    const bypassed = active && current!.enabled === false;
    const defaults = preset ? LAYER_ANIMATION_PRESET_DEFAULTS[preset] : null;
    const phaseWindow = windows[phase];
    const cards = QUICK_PRESETS[phase].filter((card) => !card.textOnly || layer.type === 'text');
    const deepOpen = active && openDeep[phase];
    const direction = current ? (current.direction ?? (preset ? defaults!.direction : 'up')) : 'up';

    return (
      <section
        key={phase}
        className="effects-animation-phase"
        data-effect-group={phase}
        data-testid={'effect-animation-' + phase}
        data-active={active ? 'true' : 'false'}
        data-bypassed={bypassed ? 'true' : 'false'}
      >
        <div className={'effects-row effects-group-row' + (bypassed ? ' bypassed' : '')}>
          <div className="effects-cell-left">
            {active && (
              <button
                type="button"
                className="effects-chevron"
                aria-label={(deepOpen ? '折叠' : '展开') + label + '参数'}
                aria-expanded={deepOpen}
                data-testid={'effect-animation-' + phase + '-deep-toggle'}
                onClick={() => setOpenDeep((prev) => ({ ...prev, [phase]: !prev[phase] }))}
              >
                {deepOpen ? '▾' : '▸'}
              </button>
            )}
            {active && (
              <input
                type="checkbox"
                className="effects-bypass"
                aria-label={'启用' + label}
                checked={!bypassed}
                disabled={disabled}
                data-testid={'effect-animation-' + phase + '-bypass'}
                onChange={(event) =>
                  applyChange(phase, (animation) => ({
                    ...animation,
                    enabled: event.target.checked,
                  }))
                }
              />
            )}
            <span className="effects-fx-tag">fx</span>
            <strong className="effects-group-title">{label}</strong>
            <span
              className={'effects-animation-state' + (bypassed ? ' bypassed' : '')}
              data-testid={'effect-animation-' + phase + '-state'}
            >
              {!active
                ? '未套用'
                : bypassed
                  ? '已旁路'
                  : phasePresetLabel(phase, preset) +
                    ' · ' +
                    formatNumber(clampLayerAnimationDuration(current!.duration), 2) +
                    's'}
            </span>
          </div>
          {!isNarrow && (
            <div className="effects-lane effects-group-lane">
              {active && phaseWindow && (
                <div
                  className="effects-animation-window"
                  data-testid={'effect-animation-' + phase + '-window'}
                  style={{
                    left: timeToX(phaseWindow.start),
                    width: Math.max(4, phaseWindow.duration * pxPerSecond),
                  }}
                  title={
                    label +
                    '区间：' +
                    formatNumber(phaseWindow.start, 2) +
                    's – ' +
                    formatNumber(phaseWindow.end, 2) +
                    's'
                  }
                />
              )}
            </div>
          )}
        </div>

        <div className="effects-animation-cards" role="group" aria-label={label + '预设'}>
          {cards.map((card) => {
            const selected = card.preset === 'none' ? !active : active && preset === card.preset;
            return (
              <button
                key={card.preset}
                type="button"
                className={
                  'effects-animation-card' +
                  (selected ? ' active' : '') +
                  (card.preset === 'none' ? ' none' : '')
                }
                aria-pressed={selected}
                data-preset={card.preset}
                data-testid={'effect-animation-' + phase + '-card-' + card.preset}
                title={'一键套用「' + card.label + '」到' + label + '（只改这一侧）'}
                disabled={disabled}
                onClick={() => {
                  const patch = quickPresetPatch(layer, phase, card.preset);
                  if (patch) onPatch(patch);
                }}
              >
                {card.label}
              </button>
            );
          })}
        </div>

        {active && current && (
          <div className="effects-row effects-prop-row">
            <div className="effects-cell-left">
              <span className="effects-prop-spacer" aria-hidden="true" />
              {presetSupportsDirection(preset!) && (
                <label className="effects-animation-field">
                  <span className="effects-prop-label">方向</span>
                  <select
                    className="effects-animation-select"
                    aria-label={label + '方向'}
                    data-testid={'effect-animation-' + phase + '-direction'}
                    value={direction}
                    disabled={disabled}
                    onChange={(event) =>
                      applyChange(phase, (animation) => ({
                        ...animation,
                        direction: event.target.value as LayerAnimationDirection,
                      }))
                    }
                  >
                    {DIRECTION_ORDER.map((option) => (
                      <option key={option} value={option}>
                        {DIRECTION_LABELS[option]}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <span className="effects-prop-label">时长</span>
              <div className="effects-prop-values">
                <ScrubInput
                  label={label + '时长'}
                  value={clampLayerAnimationDuration(current.duration)}
                  unit="s"
                  min={LAYER_ANIMATION_MIN_DURATION}
                  max={LAYER_ANIMATION_MAX_DURATION}
                  step={0.05}
                  decimals={2}
                  disabled={disabled}
                  testId={'effect-animation-' + phase + '-duration'}
                  onCommit={(duration) =>
                    applyChange(phase, (animation) => ({
                      ...animation,
                      duration: clampLayerAnimationDuration(duration),
                    }))
                  }
                />
              </div>
            </div>
            {!isNarrow && <div className="effects-lane effects-empty-lane" />}
          </div>
        )}

        {active && current && deepOpen && (
          <>
            {presetSupportsDistance(preset!) && (
              <div className="effects-row effects-prop-row">
                <div className="effects-cell-left">
                  <span className="effects-prop-spacer" aria-hidden="true" />
                  <span className="effects-prop-label">位移</span>
                  <div className="effects-prop-values">
                    <ScrubInput
                      label={label + '位移'}
                      value={
                        current.distance ??
                        (preset === 'fly'
                          ? autoFlyDistance(layer, direction, stage)
                          : defaults!.distance)
                      }
                      unit="px"
                      min={0}
                      max={10000}
                      step={1}
                      decimals={1}
                      disabled={disabled}
                      testId={'effect-animation-' + phase + '-distance'}
                      onCommit={(distance) =>
                        applyChange(phase, (animation) => ({
                          ...animation,
                          distance,
                        }))
                      }
                    />
                  </div>
                </div>
                {!isNarrow && <div className="effects-lane effects-empty-lane" />}
              </div>
            )}

            {presetSupportsScale(preset!) && (
              <div className="effects-row effects-prop-row">
                <div className="effects-cell-left">
                  <span className="effects-prop-spacer" aria-hidden="true" />
                  <span className="effects-prop-label">起始缩放</span>
                  <div className="effects-prop-values">
                    <ScrubInput
                      label={label + '起始缩放'}
                      value={(current.scaleFrom ?? defaults!.scaleFrom) * 100}
                      unit="%"
                      min={1}
                      max={1000}
                      step={1}
                      decimals={1}
                      disabled={disabled}
                      testId={'effect-animation-' + phase + '-scale'}
                      onCommit={(percent) =>
                        applyChange(phase, (animation) => ({
                          ...animation,
                          scaleFrom: percent / 100,
                        }))
                      }
                    />
                  </div>
                </div>
                {!isNarrow && <div className="effects-lane effects-empty-lane" />}
              </div>
            )}

            {presetSupportsDamping(preset!) && (
              <div className="effects-row effects-prop-row">
                <div className="effects-cell-left">
                  <span className="effects-prop-spacer" aria-hidden="true" />
                  <span className="effects-prop-label">弹性阻尼</span>
                  <div className="effects-prop-values">
                    <ScrubInput
                      label={label + '弹性阻尼'}
                      value={current.damping ?? defaults!.damping}
                      min={0}
                      max={1}
                      step={0.05}
                      decimals={2}
                      disabled={disabled}
                      testId={'effect-animation-' + phase + '-damping'}
                      onCommit={(damping) =>
                        applyChange(phase, (animation) => ({
                          ...animation,
                          damping,
                        }))
                      }
                    />
                  </div>
                </div>
                {!isNarrow && <div className="effects-lane effects-empty-lane" />}
              </div>
            )}

            <div className="effects-row effects-prop-row">
              <div className="effects-cell-left">
                <span className="effects-prop-spacer" aria-hidden="true" />
                <span className="effects-prop-label">初始角度</span>
                <div className="effects-prop-values">
                  <ScrubInput
                    label={label + '初始角度'}
                    value={current.angleFrom ?? 0}
                    unit="°"
                    min={-360}
                    max={360}
                    step={1}
                    decimals={1}
                    disabled={disabled}
                    testId={'effect-animation-' + phase + '-angle'}
                    onCommit={(angle) =>
                      applyChange(phase, (animation) => ({
                        ...animation,
                        angleFrom: angle,
                      }))
                    }
                  />
                </div>
              </div>
              {!isNarrow && <div className="effects-lane effects-empty-lane" />}
            </div>

            <div className="effects-row effects-prop-row">
              <div className="effects-cell-left">
                <span className="effects-prop-spacer" aria-hidden="true" />
                <span className="effects-prop-label">缓动</span>
                <div className="effects-prop-values">
                  <select
                    className="effects-animation-select"
                    aria-label={label + '缓动'}
                    data-testid={'effect-animation-' + phase + '-easing'}
                    value={layerAnimationEasing(current)}
                    disabled={disabled}
                    onChange={(event) => {
                      const next = event.target.value as KeyframeEasing;
                      applyChange(phase, (animation) => {
                        if (next === 'bezier') {
                          return {
                            ...animation,
                            easing: 'bezier',
                            bezier: animation.bezier ?? PRESET_BEZIER['ease-in-out'],
                          };
                        }
                        const { bezier: _bezier, ...rest } = animation;
                        return { ...rest, easing: next };
                      });
                    }}
                  >
                    {ANIMATION_EASING_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {!isNarrow && <div className="effects-lane effects-empty-lane" />}
            </div>

            {layerAnimationEasing(current) === 'bezier' && (
              <div className="effects-row effects-prop-row effects-bezier-row">
                <div className="effects-cell-left">
                  <span className="effects-prop-spacer" aria-hidden="true" />
                  <span className="effects-prop-label">贝塞尔</span>
                  <div className="effects-prop-values effects-bezier-values">
                    {(['x1', 'y1', 'x2', 'y2'] as const).map((handleName, index) => {
                      const bezier = current.bezier ?? PRESET_BEZIER['ease-in-out'];
                      return (
                        <ScrubInput
                          key={handleName}
                          label={label + '贝塞尔 ' + handleName.toUpperCase()}
                          prefix={handleName.toUpperCase()}
                          value={bezier[index]}
                          min={index % 2 === 0 ? 0 : -2}
                          max={index % 2 === 0 ? 1 : 3}
                          step={0.01}
                          decimals={2}
                          disabled={disabled}
                          testId={'effect-animation-' + phase + '-bezier-' + handleName}
                          onCommit={(value) =>
                            applyChange(phase, (animation) => {
                              const nextBezier = [
                                ...(animation.bezier ?? PRESET_BEZIER['ease-in-out']),
                              ] as CubicBezier;
                              nextBezier[index] = value;
                              return {
                                ...animation,
                                easing: 'bezier',
                                bezier: nextBezier,
                              };
                            })
                          }
                        />
                      );
                    })}
                  </div>
                </div>
                {!isNarrow && <div className="effects-lane effects-empty-lane" />}
              </div>
            )}

            {presetSupportsTextTuning(preset!) && (
              <div className="effects-row effects-prop-row">
                <div className="effects-cell-left">
                  <span className="effects-prop-spacer" aria-hidden="true" />
                  <span className="effects-prop-label">文字出现</span>
                  <div className="effects-prop-values">
                    <select
                      className="effects-animation-select"
                      aria-label={label + '文字出现类型'}
                      data-testid={'effect-animation-' + phase + '-text-mode'}
                      value={preset!}
                      disabled={disabled}
                      onChange={(event) => {
                        const next = event.target.value as LayerAnimationPresetId;
                        applyChange(phase, (animation) => ({
                          ...animation,
                          preset: next,
                        }));
                      }}
                    >
                      {QUICK_PRESETS[phase]
                        .filter((card) => card.textOnly)
                        .map((card) => (
                          <option key={card.preset} value={card.preset}>
                            {card.label}
                          </option>
                        ))}
                    </select>
                    {preset !== 'typewriter' && (
                      <ScrubInput
                        label={label + '柔滑过渡'}
                        value={current.textSoftness ?? defaults!.textSoftness}
                        min={0}
                        max={1}
                        step={0.05}
                        decimals={2}
                        disabled={disabled}
                        testId={'effect-animation-' + phase + '-softness'}
                        onCommit={(softness) =>
                          applyChange(phase, (animation) => ({
                            ...animation,
                            textSoftness: softness,
                          }))
                        }
                      />
                    )}
                  </div>
                </div>
                {!isNarrow && <div className="effects-lane effects-empty-lane" />}
              </div>
            )}
          </>
        )}

        {!active && (
          <div className="effects-animation-hint">
            未套用{label}：点选上方卡片即可一键套用；只改这一侧，另一侧与其他效果保持不变。
          </div>
        )}
      </section>
    );
  }

  return (
    <div className="effects-animation-quick" data-testid="effect-animation-quick">
      {ANIMATION_PHASES.map((phase) => renderPhase(phase))}
    </div>
  );
}
