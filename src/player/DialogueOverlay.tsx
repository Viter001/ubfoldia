import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { typewriterDelay } from '../core/dialogue';
import type { DialogueBeat, DialogueStyle, NineSliceInsets } from '../core/project';

export function dialogueRectStyle(rect: DialogueStyle['boxRect']): CSSProperties {
  return {
    left: rect.x * 100 + '%',
    top: rect.y * 100 + '%',
    width: rect.width * 100 + '%',
    height: rect.height * 100 + '%',
  };
}

function sliceStyle(url: string | undefined, slice: NineSliceInsets | undefined): CSSProperties {
  if (!url) return {};
  if (!slice || !Object.values(slice).some(Boolean))
    return { backgroundImage: 'url(' + JSON.stringify(url) + ')', backgroundSize: '100% 100%' };
  const sides = [slice.top, slice.right, slice.bottom, slice.left];
  return {
    backgroundColor: 'transparent',
    borderImageSource: 'url(' + JSON.stringify(url) + ')',
    borderImageSlice: sides.join(' ') + ' fill',
    borderImageWidth: sides.map((side) => Math.min(side, 200) + 'px').join(' '),
    borderImageRepeat: 'stretch',
  };
}

export function dialogueChoiceStyle(
  style: DialogueStyle,
  asset: (id: string) => string,
): CSSProperties {
  return {
    backgroundColor: style.choiceBgColor,
    color: style.choiceTextColor,
    borderColor: style.choiceBorderColor,
    ...sliceStyle(style.choiceAssetId ? asset(style.choiceAssetId) : undefined, style.choiceSlice),
  };
}

export function DialogueOverlay({
  style,
  beat,
  asset,
  choices,
  revealAll = false,
  onAdvance,
  onComplete,
  showAdvance = Boolean(onAdvance),
  preview = false,
}: {
  style: DialogueStyle;
  beat?: DialogueBeat;
  asset: (id: string) => string;
  choices?: ReactNode;
  revealAll?: boolean;
  onAdvance?: () => void;
  onComplete?: () => void;
  showAdvance?: boolean;
  preview?: boolean;
}) {
  const text = beat?.text ?? '';
  const [count, setCount] = useState(0);
  const characters = Array.from(text);
  const full = preview || revealAll || style.charsPerSecond === 0 || count >= characters.length;
  const current = characters[count];
  useEffect(() => {
    if (full || current === undefined) return;
    const timeout = setTimeout(
      () => setCount((value) => value + 1),
      typewriterDelay(count ? Array.from(text)[count - 1] : '', style.charsPerSecond),
    );
    return () => clearTimeout(timeout);
  }, [count, current, full, style.charsPerSecond, text]);
  useEffect(() => {
    if (full) onComplete?.();
  }, [full, onComplete]);
  return (
    <section
      className={'dialogue-overlay' + (preview ? ' dialogue-overlay-preview' : '')}
      aria-label="阅读框"
      data-dialogue-complete={full}
      style={{
        ...dialogueRectStyle(style.boxRect),
        backgroundColor: style.backgroundColor,
        border: style.borderWidth + 'px solid ' + style.borderColor,
        borderRadius: style.borderRadius,
        padding: style.padding.y + 'px ' + style.padding.x + 'px',
        color: style.textColor,
        fontSize: style.fontSize,
        lineHeight: style.lineHeight,
        ...sliceStyle(style.boxAssetId ? asset(style.boxAssetId) : undefined, style.boxSlice),
      }}
      onClick={(event) => {
        event.stopPropagation();
        if (onAdvance && !(event.target instanceof Element && event.target.closest('button')))
          onAdvance();
      }}
    >
      {beat?.speaker && (
        <strong className="dialogue-speaker" style={{ color: style.speakerColor }}>
          {beat.speaker}
        </strong>
      )}
      {beat && (
        <div className="dialogue-body">{full ? text : characters.slice(0, count).join('')}</div>
      )}
      {showAdvance && (
        <button
          type="button"
          className="dialogue-advance"
          aria-label="推进对白"
          onClick={onAdvance}
        >
          {style.continueAssetId ? <img alt="" src={asset(style.continueAssetId)} /> : '▾'}
        </button>
      )}
      {choices && <div className={'dialogue-choices ' + style.choiceLayout}>{choices}</div>}
    </section>
  );
}
