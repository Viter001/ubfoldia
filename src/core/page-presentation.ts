import { evaluateEasing } from './effects';
import { MAX_GRAPH_STEPS } from './interaction-runtime';
import type { KeyframeEasing, Page, PageTransition } from './project';

/**
 * 页面与转场（M4.1）的共享纯呈现逻辑：背景绘制、双页转场帧采样与页尾
 * auto-next 判定。播放器、离线阅读器和面板预览共用同一份采样，保证
 * 「编辑器预览 / 阅读器 / 独立 HTML」三端不各写一套。
 */

/** 作者未选择缓动时的页面转场默认值（页面与转场 §4.1）。 */
export const DEFAULT_PAGE_TRANSITION_EASING: KeyframeEasing = 'ease-in-out';
/** auto-next 在页面时间线耗尽后的默认等待秒数（页面与转场 §3.2）。 */
export const DEFAULT_AUTO_NEXT_DELAY = 0.5;
/** auto-next 延时上限（秒），与 schema 保持一致以防离线 book.json 传入越界/无穷值。 */
export const MAX_AUTO_NEXT_DELAY = 30;
/**
 * 零时长 auto-next 连续链的局部上限。沿用交互图既有的 64 步熔断，
 * 不新增任何持久字段；真实用户翻页或从头重置会重新计数。
 */
export const AUTO_NEXT_CHAIN_LIMIT = MAX_GRAPH_STEPS;

const ACTIVE_TRANSITION_TYPES = new Set<string>([
  'fade',
  'fade-black',
  'fade-white',
  'push',
  'cover',
  'reveal',
  'wipe',
  'zoom',
]);
const PAGE_BACKGROUND_FITS = new Set<PageBackgroundImage['fit']>(['cover', 'contain', 'fill']);
const SUPPORTED_TRANSITION_EASINGS = new Set<KeyframeEasing>([
  'linear',
  'ease-in',
  'ease-out',
  'ease-in-out',
]);

const PAGE_COLOR = /^#[0-9a-f]{6}$/i;

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

/** 与 schema 相同的十六进制颜色口径；渲染前再兜底一次，绝不拼接原始 CSS。 */
export function isPageColor(value: unknown): value is string {
  return typeof value === 'string' && PAGE_COLOR.test(value);
}

export type PageBackgroundImage = {
  assetId: string;
  fit: 'cover' | 'contain' | 'fill';
  opacity: number;
};

export type PageBackgroundPaint = {
  /** 页面盒底色；渐变/图片都衬在它上面。 */
  color: string;
  /** 仅渐变背景生成；已是可信的 CSS 渐变字符串。 */
  gradient: string | null;
  /** 仅图片背景生成；渲染方负责 URL 解析与缺失回退。 */
  image: PageBackgroundImage | null;
};

function basePaint(fallback: string): PageBackgroundPaint {
  return { color: isPageColor(fallback) ? fallback : '#ffffff', gradient: null, image: null };
}

/**
 * 把 `page.backgroundStyle` 解析成可直接用于 style 的绘制数据。
 * - solid 使用自身颜色（core 已同步到旧 background）；
 * - gradient 生成 linear/radial 字符串，颜色不合法时退回旧底色；
 * - image 只带素材 id/fit/opacity，底层继续用旧底色衬托。
 * 缺省或 `null` 时完全保持旧 `page.background` 行为。
 */
export function pageBackgroundPaint(
  page: Pick<Page, 'background' | 'backgroundStyle'>,
): PageBackgroundPaint {
  const base = basePaint(page.background);
  const style = page.backgroundStyle;
  if (!style) return base;
  if (style.kind === 'solid')
    return {
      color: isPageColor(style.color) ? style.color : base.color,
      gradient: null,
      image: null,
    };
  if (style.kind === 'gradient') {
    if (!isPageColor(style.from) || !isPageColor(style.to)) return base;
    const angle = Number.isFinite(style.angle) ? Math.min(360, Math.max(0, style.angle)) : 0;
    const gradient =
      style.mode === 'radial'
        ? 'radial-gradient(circle at 50% 50%, ' + style.from + ' 0%, ' + style.to + ' 100%)'
        : 'linear-gradient(' + angle + 'deg, ' + style.from + ' 0%, ' + style.to + ' 100%)';
    return { color: base.color, gradient, image: null };
  }
  if (style.kind === 'image') {
    if (typeof style.assetId !== 'string' || !style.assetId) return base;
    const fit = PAGE_BACKGROUND_FITS.has(style.fit) ? style.fit : 'cover';
    const opacity =
      style.opacity === undefined || !Number.isFinite(style.opacity) ? 1 : clamp01(style.opacity);
    return {
      color: base.color,
      gradient: null,
      image: {
        assetId: style.assetId,
        fit,
        opacity,
      },
    };
  }
  return base;
}

const DIRECTIONS = ['left', 'right', 'up', 'down'] as const;
export type PageTransitionDirection = (typeof DIRECTIONS)[number];

function transitionDirection(transition: PageTransition): PageTransitionDirection {
  return transition.direction ?? 'left';
}

/** 只有真正会播放的转场才值得创建冻结层；none / enabled:false / 非法时长立即清除。 */
export function isPageTransitionActive(
  transition: PageTransition | null | undefined,
): transition is PageTransition {
  return Boolean(
    transition &&
    transition.enabled !== false &&
    ACTIVE_TRANSITION_TYPES.has(transition.type) &&
    Number.isFinite(transition.duration) &&
    transition.duration > 0,
  );
}

export type PageTransitionLayerStyle = Record<string, string | number>;

export type PageTransitionSample = {
  active: boolean;
  /** 已缓动的确定性进度 0–1；non-active 时为原始夹取进度。 */
  progress: number;
  incoming: PageTransitionLayerStyle;
  outgoing: PageTransitionLayerStyle;
  /** 黑/白幕；仅 fade-black / fade-white 生成，覆盖全场且不接收指针。 */
  curtain: { color: string; opacity: number } | null;
};

const IDLE_SAMPLE: Omit<PageTransitionSample, 'progress'> = {
  active: false,
  incoming: {},
  outgoing: {},
  curtain: null,
};

/**
 * 纯帧采样：`progress` 是原始 0–1 进度，按目标页 transition 的 easing
 * 缓动后输出出入页样式。默认 ease-in-out；`bezier` 且没有控制字段时
 * 由既有 evaluateEasing fallback 处理。所有九种轨迹都在这里确定。
 */
export function samplePageTransition(
  transition: PageTransition | null | undefined,
  progress: number,
): PageTransitionSample {
  const raw = clamp01(progress);
  if (!isPageTransitionActive(transition)) return { ...IDLE_SAMPLE, progress: raw };
  // 页面转场不支持无控制点的 bezier 或会令幕布/双页卡死的 hold，旧/外部数据统一回退默认缓动。
  const easing =
    transition.easing && SUPPORTED_TRANSITION_EASINGS.has(transition.easing)
      ? transition.easing
      : DEFAULT_PAGE_TRANSITION_EASING;
  const p = clamp01(evaluateEasing(easing, raw));
  const direction = transitionDirection(transition);
  const horizontal = direction === 'left' || direction === 'right';
  const negative = direction === 'left' || direction === 'up';
  const axis = horizontal ? 'X' : 'Y';
  const translate = (fraction: number) =>
    'translate' + axis + '(' + Number((fraction * 100).toFixed(4)) + '%)';
  const slideOut = translate(negative ? -p : p);
  const slideIn = translate(negative ? 1 - p : -(1 - p));

  switch (transition.type) {
    case 'fade':
      return {
        active: true,
        progress: p,
        incoming: { opacity: p, zIndex: 2 },
        outgoing: { zIndex: 1 },
        curtain: null,
      };
    case 'fade-black':
    case 'fade-white': {
      const curtain = Math.min(p, 1 - p) * 2;
      return {
        active: true,
        progress: p,
        incoming: { opacity: p < 0.5 ? 0 : 1, zIndex: 2 },
        outgoing: { zIndex: 1 },
        curtain: {
          color: transition.type === 'fade-black' ? '#000000' : '#ffffff',
          opacity: curtain,
        },
      };
    }
    case 'push':
      return {
        active: true,
        progress: p,
        incoming: { transform: slideIn, zIndex: 2 },
        outgoing: { transform: slideOut, zIndex: 1 },
        curtain: null,
      };
    case 'cover':
      return {
        active: true,
        progress: p,
        incoming: { transform: slideIn, zIndex: 2 },
        outgoing: { zIndex: 1 },
        curtain: null,
      };
    case 'reveal':
      return {
        active: true,
        progress: p,
        incoming: { zIndex: 1 },
        outgoing: { transform: slideOut, zIndex: 2 },
        curtain: null,
      };
    case 'wipe': {
      const edge = Number(((1 - p) * 100).toFixed(4)) + '%';
      const inset =
        direction === 'left'
          ? 'inset(0% 0% 0% ' + edge + ')'
          : direction === 'right'
            ? 'inset(0% ' + edge + ' 0% 0%)'
            : direction === 'up'
              ? 'inset(' + edge + ' 0% 0% 0%)'
              : 'inset(0% 0% ' + edge + ' 0%)';
      return {
        active: true,
        progress: p,
        incoming: { clipPath: inset, zIndex: 2 },
        outgoing: { zIndex: 1 },
        curtain: null,
      };
    }
    case 'zoom':
      return {
        active: true,
        progress: p,
        incoming: {
          opacity: p,
          transform: 'scale(' + Number((1.08 - 0.08 * p).toFixed(4)) + ')',
          zIndex: 2,
        },
        outgoing: { opacity: 1 - p, zIndex: 1 },
        curtain: null,
      };
    default:
      return { ...IDLE_SAMPLE, progress: p };
  }
}

export type AutoNextDialoguePhase = 'closed' | 'beat' | 'choices';

/**
 * 真正阻塞 auto-next 的只有「阅读框里看得见的对白」：启用对白且当前 beat
 * 存在，或对白选择阶段确有可见选项。禁用对白、autoStart=false 未开启、
 * 空对白（无 beat/无选项）都不拦截。
 */
export function dialogueBlocksAutoNext(
  page: Pick<Page, 'dialogue'>,
  phase: AutoNextDialoguePhase,
  beatIndex: number,
  visibleChoiceCount: number,
): boolean {
  if (phase === 'beat') return Boolean(page.dialogue?.beats[beatIndex]);
  if (phase === 'choices') return visibleChoiceCount > 0;
  return false;
}

/**
 * auto-next 的等待时长：页面时间线耗尽后再等 delay（默认 0.5s）。
 * `duration === 0` 时就从 0s 起计，静态页也能串接。非 auto-next 返回 null。
 */
export function pageAutoNextWait(page: Pick<Page, 'endBehavior'>, duration: number): number | null {
  if (page.endBehavior?.mode !== 'auto-next') return null;
  const rawDelay = page.endBehavior.delay;
  const delay =
    rawDelay === undefined || !Number.isFinite(rawDelay)
      ? DEFAULT_AUTO_NEXT_DELAY
      : Math.min(MAX_AUTO_NEXT_DELAY, Math.max(0, rawDelay));
  return Math.max(0, Number.isFinite(duration) ? duration : 0) + delay;
}

export type AutoNextBlockReason = 'hold' | 'chain' | 'no-exit' | 'ambiguous';

export type PageAutoNextPlan =
  | { kind: 'navigate'; exit: Page['exits'][number]; targetPageId: string }
  | { kind: 'wait' }
  | { kind: 'stop'; reason: AutoNextBlockReason };

/**
 * 页尾到点后的实时判定：只在「恰好一条可用出口」时返回跳转目标。
 * 可用 = 条件已解锁且已连接目标；没有/多条都不跳。真正的门禁、变量副作用
 * 与环路保护仍由调用方走既有 resolveNavigation 与 MAX_GRAPH_STEPS。
 */
export function planPageAutoNext(input: {
  page: Pick<Page, 'endBehavior'>;
  dialogueBlocking: boolean;
  choices: ReadonlyArray<{ exit: Page['exits'][number]; locked: boolean }>;
  chainCount: number;
}): PageAutoNextPlan {
  if (input.page.endBehavior?.mode !== 'auto-next') return { kind: 'stop', reason: 'hold' };
  if (!Number.isFinite(input.chainCount) || input.chainCount >= AUTO_NEXT_CHAIN_LIMIT)
    return { kind: 'stop', reason: 'chain' };
  if (input.dialogueBlocking) return { kind: 'wait' };
  const usable = input.choices.filter((choice) => !choice.locked && Boolean(choice.exit.target));
  if (usable.length === 0) return { kind: 'stop', reason: 'no-exit' };
  if (usable.length > 1) return { kind: 'stop', reason: 'ambiguous' };
  const exit = usable[0].exit;
  return { kind: 'navigate', exit, targetPageId: exit.target! };
}
