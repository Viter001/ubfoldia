import type { KeyframeEasing, Layer, LayerPresetAnimation } from './project';

/**
 * PPT 进出场动画的纯契约层（docs/design/workspaces/page/text-and-motion.md §3）。
 *
 * 本模块只依赖 project 的 **类型**，不引入任何运行时依赖，因而不会制造
 * project -> timeline-model 之外的新环：timeline-model 与 effects 都可以安全
 * 地引用它，project 只借它做「文字预设只能用于文字层」的严格校验。
 */
export type LayerAnimationPhase = 'enter' | 'exit';
/** 预设 id；与 project.ts 的 schema 枚举保持同一份来源。 */
export type LayerAnimationPresetId = LayerPresetAnimation['preset'];
export type LayerAnimationDirection = 'up' | 'down' | 'left' | 'right';
/** 绝对 page-local 秒的动画区间；null 表示本次没有可播放的动画段。 */
export type LayerAnimationWindow = { start: number; end: number; duration: number };
export type LayerAnimationWindows = {
  enter: LayerAnimationWindow | null;
  exit: LayerAnimationWindow | null;
  /** 片段实际结束时间：固定时长取 appearAt+duration，开放尾取传入的页时长。 */
  clipEnd: number;
};
/** 逐字 / 逐字淡入 / 逐行三种文字显现模式。 */
export type LayerAnimationTextMode = 'typewriter' | 'text-fade-char' | 'text-line';
export type LayerAnimationTextProgress = {
  mode: LayerAnimationTextMode;
  /** 已可见比例 0..1；进场递增、离场递减。 */
  progress: number;
  /** 柔滑过渡强度；typewriter 缺省 0，text-fade-char 缺省 0.5，text-line 缺省 0.25。 */
  softness: number;
  phase: LayerAnimationPhase;
};
/** 一帧的进出场渲染增量：与基础姿态分离，供画布 / 播放器 / 导出共用。 */
export type LayerAnimationDelta = {
  dx: number;
  dy: number;
  scale: number;
  angle: number;
  alpha: number;
  /** CSS clip-path: inset(top right bottom left) 的百分值 0..100；非擦除为 null。 */
  clipInset: [number, number, number, number] | null;
  textProgress: LayerAnimationTextProgress | null;
};

export const LAYER_ANIMATION_PRESET_IDS: readonly LayerAnimationPresetId[] = [
  'none',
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

export const LAYER_ANIMATION_MIN_DURATION = 0.05;
export const LAYER_ANIMATION_MAX_DURATION = 30;
export const LAYER_ANIMATION_DISTANCE_LIMIT = 10000;
export const LAYER_ANIMATION_SCALE_MIN = 0.01;
export const LAYER_ANIMATION_SCALE_MAX = 10;
export const LAYER_ANIMATION_ANGLE_LIMIT = 360;
/** 无画布尺寸时的可测回退：横屏 / 竖屏各自的保守画布边长。 */
export const LAYER_ANIMATION_FALLBACK_HEIGHT = 1080;
export const LAYER_ANIMATION_FALLBACK_WIDTH = 1920;

/** 预设缺省参数；面板一键套用与深调回显共用一份同源元数据。 */
export type LayerAnimationPresetDefaults = {
  duration: number;
  direction: LayerAnimationDirection;
  distance: number;
  scaleFrom: number;
  easing: KeyframeEasing;
  damping: number;
  textSoftness: number;
};

export const LAYER_ANIMATION_PRESET_DEFAULTS: Record<
  Exclude<LayerAnimationPresetId, 'none'>,
  LayerAnimationPresetDefaults
> = {
  fade: {
    duration: 1,
    direction: 'up',
    distance: 0,
    scaleFrom: 1,
    easing: 'linear',
    damping: 0.3,
    textSoftness: 0,
  },
  float: {
    duration: 1,
    direction: 'up',
    distance: 48,
    scaleFrom: 1,
    easing: 'ease-out',
    damping: 0.3,
    textSoftness: 0,
  },
  fly: {
    duration: 1.2,
    direction: 'up',
    distance: 0,
    scaleFrom: 1,
    easing: 'ease-out',
    damping: 0.3,
    textSoftness: 0,
  },
  zoom: {
    duration: 1,
    direction: 'up',
    distance: 0,
    scaleFrom: 0.7,
    easing: 'ease-out',
    damping: 0.3,
    textSoftness: 0,
  },
  pop: {
    duration: 1,
    direction: 'up',
    distance: 0,
    scaleFrom: 0.4,
    easing: 'ease-out',
    damping: 0.3,
    textSoftness: 0,
  },
  wipe: {
    duration: 1,
    direction: 'right',
    distance: 0,
    scaleFrom: 1,
    easing: 'ease-in-out',
    damping: 0.3,
    textSoftness: 0,
  },
  typewriter: {
    duration: 1.5,
    direction: 'up',
    distance: 0,
    scaleFrom: 1,
    easing: 'linear',
    damping: 0.3,
    textSoftness: 0,
  },
  'text-fade-char': {
    duration: 1.5,
    direction: 'up',
    distance: 0,
    scaleFrom: 1,
    easing: 'ease-out',
    damping: 0.3,
    textSoftness: 0.5,
  },
  'text-line': {
    duration: 1.5,
    direction: 'up',
    distance: 0,
    scaleFrom: 1,
    easing: 'ease-out',
    damping: 0.3,
    textSoftness: 0.25,
  },
};

const TEXT_PRESETS: ReadonlySet<string> = new Set(['typewriter', 'text-fade-char', 'text-line']);

export function isTextAnimationPreset(preset: string): boolean {
  return TEXT_PRESETS.has(preset);
}

function finiteNumber(value: number | null | undefined, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function roundSeconds(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 1000) / 1000;
}

/** Duration as authored, clamped to the documented 0.05..30 s window. */
export function clampLayerAnimationDuration(duration: number): number {
  if (!Number.isFinite(duration)) return 1;
  return clamp(duration, LAYER_ANIMATION_MIN_DURATION, LAYER_ANIMATION_MAX_DURATION);
}

/** True when this preset actually animates (preset authored, non-none, not bypassed). */
export function isLayerAnimationActive(
  animation: LayerPresetAnimation | null | undefined,
): animation is LayerPresetAnimation {
  return Boolean(animation) && animation!.preset !== 'none' && animation!.enabled !== false;
}

/** Effective authored duration in seconds; 0 when the animation is a no-op. */
export function layerAnimationDuration(animation: LayerPresetAnimation | null | undefined): number {
  if (!isLayerAnimationActive(animation)) return 0;
  return clampLayerAnimationDuration(animation.duration);
}

/** 预设缺省缓动；legacy fade 缺省 linear，保持旧版线性表现。 */
export function layerAnimationEasing(animation: LayerPresetAnimation): KeyframeEasing {
  if (animation.easing !== undefined) return animation.easing;
  if (animation.preset === 'none') return 'linear';
  return LAYER_ANIMATION_PRESET_DEFAULTS[animation.preset].easing;
}

/**
 * 当前阶段的进/出场配置。显式 null 是「没有动画」的作者决定，绝不回落到旧
 * fade；只有 enter 字段完全缺省（旧工程）才把 layer.effect 的 fade 映射为
 * 线性 fade 预设，并保留旧 enabled 旁路开关。
 */
export function getLayerAnimation(
  layer: Layer,
  phase: LayerAnimationPhase,
): LayerPresetAnimation | null {
  const animation = phase === 'enter' ? layer.enterAnimation : layer.exitAnimation;
  if (animation !== undefined) return animation;
  if (phase !== 'enter') return null;
  const effect = layer.effect;
  if (!effect || effect.type !== 'fade') return null;
  return {
    preset: 'fade',
    duration: effect.duration,
    ...(effect.enabled === undefined ? {} : { enabled: effect.enabled }),
  };
}

/**
 * 绝对 page-local 秒的动画窗口（片段头进、片段尾出）。
 *
 * - 固定时长片段：clipEnd = appearAt + duration，绝不因动画延长片段；
 * - 开放尾片段：clipEnd 取传入的 pagePlaybackDuration（每个图层各自的真实
 *   播放页长）；未传入时回退到「进+出」的最低播放长度，与 pagePlaybackDuration
 *   的下限一致；
 * - 请求总时长超过可用长度时，进出两端按比例压缩，互不重叠也不向外延长。
 */
export function getLayerAnimationWindows(
  layer: Layer,
  pageDuration?: number,
): LayerAnimationWindows {
  const appearAt = Math.max(0, finiteNumber(layer.appearAt));
  const enterRequested = layerAnimationDuration(getLayerAnimation(layer, 'enter'));
  const exitRequested = layerAnimationDuration(getLayerAnimation(layer, 'exit'));
  let clipEnd: number;
  if (layer.duration !== null && layer.duration !== undefined) {
    clipEnd = appearAt + Math.max(0, finiteNumber(layer.duration));
  } else if (typeof pageDuration === 'number' && Number.isFinite(pageDuration)) {
    clipEnd = Math.max(pageDuration, appearAt);
  } else {
    clipEnd = appearAt + enterRequested + exitRequested;
  }
  const available = Math.max(0, clipEnd - appearAt);
  let enterDuration = enterRequested;
  let exitDuration = exitRequested;
  const requested = enterDuration + exitDuration;
  if (requested > available) {
    if (available <= 0) {
      enterDuration = 0;
      exitDuration = 0;
    } else {
      const factor = available / requested;
      enterDuration *= factor;
      exitDuration *= factor;
    }
  }
  enterDuration = roundSeconds(Math.max(0, enterDuration));
  exitDuration = roundSeconds(Math.max(0, Math.min(exitDuration, available - enterDuration)));
  const clipEndRounded = roundSeconds(clipEnd);
  const enterStart = roundSeconds(appearAt);
  let enterEnd = roundSeconds(appearAt + enterDuration);
  const exitEnd = clipEndRounded;
  let exitStart = roundSeconds(clipEndRounded - exitDuration);
  if (enterDuration > 0 && exitDuration > 0 && enterEnd > exitStart) {
    enterEnd = exitStart;
  }
  const enter =
    enterRequested > 0 && enterEnd > enterStart
      ? { start: enterStart, end: enterEnd, duration: roundSeconds(enterEnd - enterStart) }
      : null;
  if (exitStart < enterStart) exitStart = enterStart;
  const exit =
    exitRequested > 0 && exitEnd > exitStart
      ? { start: exitStart, end: exitEnd, duration: roundSeconds(exitEnd - exitStart) }
      : null;
  return { enter, exit, clipEnd: clipEndRounded };
}

export function identityLayerAnimationDelta(): LayerAnimationDelta {
  return { dx: 0, dy: 0, scale: 1, angle: 0, alpha: 1, clipInset: null, textProgress: null };
}

function directionVector(direction: LayerAnimationDirection): { x: number; y: number } {
  switch (direction) {
    case 'down':
      return { x: 0, y: 1 };
    case 'left':
      return { x: -1, y: 0 };
    case 'right':
      return { x: 1, y: 0 };
    default:
      return { x: 0, y: -1 };
  }
}

/**
 * Default off-stage fly travel distance for a layer, accounting for both
 * keyframed and static scale/rotation (when motion is enabled) and any
 * off-stage starting offset. Shared by runtime sampling and Effects UI.
 */
export function defaultFlyDistance(
  layer: Layer,
  direction: LayerAnimationDirection,
  stage?: { width: number; height: number },
): number {
  const horizontal = direction === 'left' || direction === 'right';
  const fallback = horizontal ? LAYER_ANIMATION_FALLBACK_WIDTH : LAYER_ANIMATION_FALLBACK_HEIGHT;
  const stageExtent = finiteNumber(
    stage ? (horizontal ? stage.width : stage.height) : fallback,
    fallback,
  );
  let maxScaleX = 1;
  let maxScaleY = 1;
  const motionActive = Boolean(layer.motion && layer.motion.enabled !== false);
  if (motionActive && layer.motion) {
    if (layer.motion.staticScale !== undefined) {
      const sx = Math.abs(finiteNumber(layer.motion.staticScale, 1));
      const sy =
        layer.motion.uniformScale === false && layer.motion.staticScaleY !== undefined
          ? Math.abs(finiteNumber(layer.motion.staticScaleY, sx))
          : sx;
      maxScaleX = Math.max(maxScaleX, sx);
      maxScaleY = Math.max(maxScaleY, sy);
    } else if (layer.motion.uniformScale === false && layer.motion.staticScaleY !== undefined) {
      maxScaleY = Math.max(maxScaleY, Math.abs(finiteNumber(layer.motion.staticScaleY, 1)));
    }
    const scales = layer.motion.scale;
    if (scales?.length) {
      for (const key of scales) {
        const sx = Math.abs(finiteNumber(key.value, 1));
        const sy = Math.abs(finiteNumber(key.valueY ?? key.value, sx));
        maxScaleX = Math.max(maxScaleX, sx);
        maxScaleY = Math.max(maxScaleY, sy);
      }
    }
  }
  const scaledW = Math.max(0, finiteNumber(layer.width)) * maxScaleX;
  const scaledH = Math.max(0, finiteNumber(layer.height)) * maxScaleY;
  const angles = [0];
  if (motionActive && layer.motion) {
    if (layer.motion.staticAngle !== undefined) {
      angles.push(finiteNumber(layer.motion.staticAngle, 0));
    }
    if (layer.motion.rotation?.length) {
      for (const key of layer.motion.rotation) {
        angles.push(finiteNumber(key.angle, 0));
      }
    }
  }
  let rotatedExtent = horizontal ? scaledW : scaledH;
  for (const deg of angles) {
    const rad = (deg * Math.PI) / 180;
    const cos = Math.abs(Math.cos(rad));
    const sin = Math.abs(Math.sin(rad));
    const ext = horizontal ? scaledW * cos + scaledH * sin : scaledW * sin + scaledH * cos;
    rotatedExtent = Math.max(rotatedExtent, ext);
  }
  const pos = horizontal ? finiteNumber(layer.x, 0) : finiteNumber(layer.y, 0);
  const offStageMargin = Math.max(0, -pos, pos - stageExtent);
  return Math.min(
    LAYER_ANIMATION_DISTANCE_LIMIT,
    stageExtent + Math.max(0, rotatedExtent) + offStageMargin,
  );
}

function wipeInset(
  direction: LayerAnimationDirection,
  present: number,
  phase: LayerAnimationPhase,
): [number, number, number, number] {
  const hidden = roundSeconds(clamp((1 - present) * 100, 0, 100));
  if (phase === 'enter') {
    // Enter reveals along `direction` (e.g. 'right' reveals left -> right by
    // shrinking the right inset from 100% to 0%).
    switch (direction) {
      case 'down':
        return [0, 0, hidden, 0];
      case 'up':
        return [hidden, 0, 0, 0];
      case 'left':
        return [0, 0, 0, hidden];
      default:
        return [0, hidden, 0, 0];
    }
  }
  // Exit wipes away along `direction` (e.g. 'right' sweeps left -> right by
  // growing the left inset from 0% to 100%).
  switch (direction) {
    case 'down':
      return [hidden, 0, 0, 0];
    case 'up':
      return [0, 0, hidden, 0];
    case 'left':
      return [0, hidden, 0, 0];
    default:
      return [0, 0, 0, hidden];
  }
}

/**
 * 把已缓动的「在场比例」映射成渲染增量；调用方负责用 evaluateEasing 处理
 * 自定义 bezier，本函数保持纯数学、可在任何端复算。
 *
 * present：0 = 完全离场姿态，1 = 正常姿态；出场由调用方按反时间传入。
 */
export function layerAnimationDelta(
  animation: LayerPresetAnimation,
  phase: LayerAnimationPhase,
  present: number,
  layer: Layer,
  stage?: { width: number; height: number },
): LayerAnimationDelta {
  const preset = animation.preset;
  if (preset === 'none') return identityLayerAnimationDelta();
  if (isTextAnimationPreset(preset) && layer.type !== 'text') {
    return identityLayerAnimationDelta();
  }
  const defaults = LAYER_ANIMATION_PRESET_DEFAULTS[preset];
  const rawT = finiteNumber(present, 1);
  const t = clamp(rawT, 0, 1);
  const rawAway = 1 - rawT;
  const delta = identityLayerAnimationDelta();
  const direction = animation.direction ?? defaults.direction;
  switch (preset) {
    case 'fade':
      delta.alpha = t;
      break;
    case 'float': {
      const distance = Math.max(
        0,
        Math.min(
          LAYER_ANIMATION_DISTANCE_LIMIT,
          finiteNumber(animation.distance, defaults.distance),
        ),
      );
      const vector = directionVector(direction);
      // direction = travel direction: enter starts on the opposite side, exit
      // leaves towards it (both read the same reversed-time present value).
      const sign = phase === 'exit' ? 1 : -1;
      delta.alpha = t;
      delta.dx = sign * vector.x * distance * rawAway;
      delta.dy = sign * vector.y * distance * rawAway;
      break;
    }
    case 'fly': {
      const distance = Math.max(
        0,
        Math.min(
          LAYER_ANIMATION_DISTANCE_LIMIT,
          animation.distance === undefined
            ? defaultFlyDistance(layer, direction, stage)
            : finiteNumber(animation.distance, defaults.distance),
        ),
      );
      const vector = directionVector(direction);
      const sign = phase === 'exit' ? 1 : -1;
      delta.dx = sign * vector.x * distance * rawAway;
      delta.dy = sign * vector.y * distance * rawAway;
      break;
    }
    case 'zoom': {
      const scaleFrom = clamp(
        finiteNumber(animation.scaleFrom, defaults.scaleFrom),
        LAYER_ANIMATION_SCALE_MIN,
        LAYER_ANIMATION_SCALE_MAX,
      );
      delta.alpha = t;
      delta.scale = clamp(
        scaleFrom + (1 - scaleFrom) * rawT,
        LAYER_ANIMATION_SCALE_MIN,
        LAYER_ANIMATION_SCALE_MAX,
      );
      break;
    }
    case 'pop': {
      const scaleFrom = clamp(
        finiteNumber(animation.scaleFrom, defaults.scaleFrom),
        LAYER_ANIMATION_SCALE_MIN,
        LAYER_ANIMATION_SCALE_MAX,
      );
      const damping = clamp(finiteNumber(animation.damping, defaults.damping), 0, 1);
      const c1 = 1.70158 * (1 - damping);
      const c3 = c1 + 1;
      const back = t <= 0 ? 0 : t >= 1 ? 1 : 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
      delta.alpha = t;
      delta.scale = clamp(
        scaleFrom + (1 - scaleFrom) * back,
        LAYER_ANIMATION_SCALE_MIN,
        LAYER_ANIMATION_SCALE_MAX,
      );
      break;
    }
    case 'wipe':
      delta.clipInset = wipeInset(direction, t, phase);
      break;
    case 'typewriter':
    case 'text-fade-char':
    case 'text-line': {
      const softness = clamp(finiteNumber(animation.textSoftness, defaults.textSoftness), 0, 1);
      delta.textProgress = {
        mode: preset,
        progress: roundSeconds(t),
        softness: roundSeconds(softness),
        phase,
      };
      break;
    }
    default:
      return identityLayerAnimationDelta();
  }
  const angleFrom = clamp(
    finiteNumber(animation.angleFrom, 0),
    -LAYER_ANIMATION_ANGLE_LIMIT,
    LAYER_ANIMATION_ANGLE_LIMIT,
  );
  if (angleFrom !== 0) delta.angle = angleFrom * rawAway;
  return delta;
}
