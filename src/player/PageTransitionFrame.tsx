import type { CSSProperties, ReactNode } from 'react';
import type { PageTransition } from '../core/project';
import { samplePageTransition } from '../core/page-presentation';

/**
 * 双页转场视图（M4.1）：同一份纯帧采样同时服务阅读器/编辑器预览与
 * 「页面与转场」面板的转场预览。`incoming` 必须由调用方以稳定 key 挂载，
 * 转场结束时只是移走冻结的 `outgoing`，不会重挂新页导致静帧跳回或音频重启。
 *
 * 给定作品宽高比时，双页层共享居中的实际画幅。位移百分比随画幅缩放。
 */
export type PageTransitionFrameProps = {
  /** 目标页的转场配置；none / enabled:false 时立即回到单页。 */
  transition: PageTransition | null | undefined;
  /** 原始 0–1 进度；缓动由 samplePageTransition 统一应用。 */
  progress: number;
  incoming: ReactNode;
  /** 离场页冻结帧；缺省时不渲染 outgoing 层。 */
  outgoing?: ReactNode;
  /** 两层各自的页面身份，供真实 Electron 验收按 data-page-id 定位。 */
  incomingPageId?: string;
  outgoingPageId?: string;
  aspectRatio?: number;
  className?: string;
  style?: CSSProperties;
};

export function PageTransitionFrame({
  transition,
  progress,
  incoming,
  outgoing,
  incomingPageId,
  outgoingPageId,
  aspectRatio,
  className,
  style,
}: PageTransitionFrameProps) {
  const sample = samplePageTransition(transition, progress);
  const active = sample.active && Boolean(outgoing);
  const boundsStyle =
    aspectRatio && Number.isFinite(aspectRatio) && aspectRatio > 0
      ? ({ '--page-transition-aspect': aspectRatio } as CSSProperties)
      : undefined;
  return (
    <div
      className={'page-transition-frame' + (className ? ' ' + className : '')}
      data-transition-state={active ? 'active' : 'idle'}
      data-transition-type={active ? transition?.type : undefined}
      style={style}
    >
      <div className="page-transition-bounds" style={boundsStyle}>
        <div
          className="page-transition-layer page-transition-incoming"
          data-testid={active ? 'page-transition-incoming' : undefined}
          data-page-id={active ? incomingPageId : undefined}
          style={active ? (sample.incoming as CSSProperties) : undefined}
        >
          {incoming}
        </div>
        {active && (
          <div
            className="page-transition-layer page-transition-outgoing"
            data-testid="page-transition-outgoing"
            data-page-id={outgoingPageId}
            aria-hidden="true"
            inert
            style={sample.outgoing as CSSProperties}
          >
            {outgoing}
          </div>
        )}
        {active && sample.curtain && (
          <div
            className="page-transition-curtain"
            data-testid="page-transition-curtain"
            aria-hidden="true"
            style={{
              backgroundColor: sample.curtain.color,
              opacity: sample.curtain.opacity,
              zIndex: 4,
            }}
          />
        )}
      </div>
    </div>
  );
}
