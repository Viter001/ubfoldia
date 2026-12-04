import { useState, type PointerEvent as ReactPointerEvent } from 'react';
import { DEFAULT_DIALOGUE_STYLE } from '../core/dialogue';
import type {
  Asset,
  DialogueBeat,
  DialogueStyle,
  NineSliceInsets,
  PageDialogue,
  VariableDef,
} from '../core/project';
import { uid } from '../core/ids';
import { DialogueOverlay, dialogueChoiceStyle, dialogueRectStyle } from '../player/DialogueOverlay';
import { CommitInput, ConditionFields, EffectsFields, Field } from './InteractionFields';

export const EMPTY_DIALOGUE: PageDialogue = { enabled: false, beats: [] };

export function AssetSelect({
  assets,
  kind,
  value,
  onChange,
}: {
  assets: readonly Asset[];
  kind: Asset['kind'];
  value?: string | null;
  onChange: (id: string | null) => void;
}) {
  return (
    <select value={value ?? ''} onChange={(event) => onChange(event.currentTarget.value || null)}>
      <option value="">无</option>
      {assets
        .filter((asset) => asset.kind === kind)
        .map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
    </select>
  );
}

export function DialogueSettings({
  dialogue,
  styles,
  onChange,
}: {
  dialogue: PageDialogue;
  styles: readonly DialogueStyle[];
  onChange: (patch: Partial<PageDialogue>) => void;
}) {
  return (
    <>
      <Field name="启用本页阅读框">
        <input
          type="checkbox"
          checked={dialogue.enabled}
          onChange={(event) => onChange({ enabled: event.currentTarget.checked })}
        />
      </Field>
      <Field name="本页皮肤">
        <select
          value={dialogue.styleId === undefined ? 'first' : (dialogue.styleId ?? '')}
          onChange={(event) =>
            onChange({
              styleId:
                event.currentTarget.value === 'first'
                  ? undefined
                  : event.currentTarget.value || null,
            })
          }
        >
          <option value="first">书中首个皮肤</option>
          <option value="">经典深色</option>
          {styles.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </Field>
      <Field name="进入页面时播放对白">
        <input
          type="checkbox"
          checked={dialogue.autoStart !== false}
          onChange={(event) => onChange({ autoStart: event.currentTarget.checked })}
        />
      </Field>
      <Field name="点击舞台空白处推进">
        <input
          type="checkbox"
          checked={dialogue.clickStageToAdvance !== false}
          onChange={(event) => onChange({ clickStageToAdvance: event.currentTarget.checked })}
        />
      </Field>
    </>
  );
}

export function StyleInspector({
  style,
  assets,
  onChange,
  onCopy,
  onDelete,
}: {
  style: DialogueStyle;
  assets: readonly Asset[];
  onChange: (patch: Partial<DialogueStyle>) => void;
  onCopy: () => void;
  onDelete: () => void;
}) {
  const sliceStart: NineSliceInsets = { top: 20, right: 20, bottom: 20, left: 20 };
  return (
    <section>
      <h3>阅读框皮肤</h3>
      <Field name="皮肤名称">
        <CommitInput
          value={style.name}
          required
          maxLength={80}
          onCommit={(name) => onChange({ name })}
        />
      </Field>
      <div className="interaction-button-row">
        <button type="button" onClick={onCopy}>
          复制皮肤
        </button>
        <button type="button" className="danger" onClick={onDelete}>
          删除皮肤
        </button>
      </div>
      <details open>
        <summary>框体和边距</summary>
        {(
          [
            ['x', '水平位置'],
            ['y', '垂直位置'],
            ['width', '宽度'],
            ['height', '高度'],
          ] as const
        ).map(([key, label]) => (
          <Field key={key} name={label + ' %'}>
            <CommitInput
              type="number"
              required
              step="0.1"
              min={key === 'x' || key === 'y' ? 0 : 1}
              max={100}
              value={Math.round(style.boxRect[key] * 1000) / 10}
              onCommit={(value) => {
                const boxRect = { ...style.boxRect, [key]: Number(value) / 100 };
                boxRect.x = Math.min(boxRect.x, 1 - boxRect.width);
                boxRect.y = Math.min(boxRect.y, 1 - boxRect.height);
                onChange({ boxRect });
              }}
            />
          </Field>
        ))}
        <div className="interaction-field-pair">
          <Field name="水平内边距">
            <CommitInput
              type="number"
              required
              min={4}
              max={64}
              value={style.padding.x}
              onCommit={(value) => onChange({ padding: { ...style.padding, x: Number(value) } })}
            />
          </Field>
          <Field name="垂直内边距">
            <CommitInput
              type="number"
              required
              min={4}
              max={64}
              value={style.padding.y}
              onCommit={(value) => onChange({ padding: { ...style.padding, y: Number(value) } })}
            />
          </Field>
        </div>
        {(
          [
            ['borderWidth', '描边宽度', 0, 16],
            ['borderRadius', '圆角', 0, 48],
          ] as const
        ).map(([key, label, min, max]) => (
          <Field key={key} name={label}>
            <CommitInput
              type="number"
              required
              min={min}
              max={max}
              value={style[key]}
              onCommit={(value) => onChange({ [key]: Number(value) })}
            />
          </Field>
        ))}
      </details>
      <details open>
        <summary>贴图和九宫格</summary>
        {(
          [
            ['boxAssetId', '阅读框贴图', 'boxSlice'],
            ['choiceAssetId', '选项贴图', 'choiceSlice'],
          ] as const
        ).map(([key, label, sliceKey]) => (
          <fieldset key={key}>
            <legend>{label}</legend>
            <AssetSelect
              assets={assets}
              kind="image"
              value={style[key]}
              onChange={(id) =>
                onChange({
                  [key]: id,
                  ...(id && !style[sliceKey] ? { [sliceKey]: sliceStart } : {}),
                })
              }
            />
            {style[key] && (
              <div className="interaction-field-pair">
                {(
                  [
                    ['top', '上'],
                    ['right', '右'],
                    ['bottom', '下'],
                    ['left', '左'],
                  ] as const
                ).map(([side, label]) => (
                  <Field key={side} name={label + '切片 px'}>
                    <CommitInput
                      type="number"
                      required
                      min={0}
                      max={200}
                      value={(style[sliceKey] ?? sliceStart)[side]}
                      onCommit={(value) =>
                        onChange({
                          [sliceKey]: { ...(style[sliceKey] ?? sliceStart), [side]: Number(value) },
                        })
                      }
                    />
                  </Field>
                ))}
              </div>
            )}
          </fieldset>
        ))}
        <Field name="继续角标贴图">
          <AssetSelect
            assets={assets}
            kind="image"
            value={style.continueAssetId}
            onChange={(continueAssetId) => onChange({ continueAssetId })}
          />
        </Field>
      </details>
      <details open>
        <summary>文字和选项</summary>
        <div className="interaction-field-pair">
          {(
            [
              ['backgroundColor', '框底色'],
              ['borderColor', '框边色'],
              ['textColor', '正文'],
              ['speakerColor', '说话人'],
              ['choiceBgColor', '选项底色'],
              ['choiceTextColor', '选项文字'],
              ['choiceBorderColor', '选项边色'],
            ] as const
          ).map(([key, label]) => (
            <Field key={key} name={label}>
              <CommitInput
                value={style[key]}
                required
                pattern="#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?"
                maxLength={9}
                onCommit={(value) => onChange({ [key]: value })}
              />
            </Field>
          ))}
        </div>
        {(
          [
            ['fontSize', '字号', 12, 64, 1],
            ['lineHeight', '行高', 1, 2.4, 0.1],
            ['charsPerSecond', '逐字速度（字／秒）', 0, 120, 1],
          ] as const
        ).map(([key, label, min, max, step]) => (
          <Field key={key} name={label}>
            <CommitInput
              type="number"
              required
              min={min}
              max={max}
              step={step}
              value={style[key]}
              onCommit={(value) => onChange({ [key]: Number(value) })}
            />
          </Field>
        ))}
        <Field name="选项布局">
          <select
            value={style.choiceLayout}
            onChange={(event) =>
              onChange({ choiceLayout: event.currentTarget.value === 'row' ? 'row' : 'stack' })
            }
          >
            <option value="stack">纵向叠排</option>
            <option value="row">横向等距</option>
          </select>
        </Field>
      </details>
    </section>
  );
}

export function BeatInspector({
  beat,
  assets,
  definitions,
  playingId,
  onAudition,
  onChange,
  onDelete,
}: {
  beat: DialogueBeat;
  assets: readonly Asset[];
  definitions: readonly VariableDef[];
  playingId?: string | null;
  onAudition?: (id: string) => void;
  onChange: (patch: Partial<DialogueBeat>) => void;
  onDelete: () => void;
}) {
  return (
    <section>
      <h3>对白节拍</h3>
      <Field name="说话人">
        <CommitInput
          value={beat.speaker}
          maxLength={80}
          onCommit={(speaker) => onChange({ speaker })}
        />
      </Field>
      <Field name="正文">
        <textarea
          key={beat.text}
          defaultValue={beat.text}
          rows={4}
          maxLength={2000}
          onBlur={(event) => {
            if (event.currentTarget.value !== beat.text)
              onChange({ text: event.currentTarget.value });
          }}
        />
      </Field>
      <Field name="节拍配音">
        <AssetSelect
          assets={assets}
          kind="audio"
          value={beat.voiceAssetId}
          onChange={(voiceAssetId) => onChange({ voiceAssetId })}
        />
      </Field>
      {beat.voiceAssetId && (
        <button type="button" onClick={() => onAudition?.(beat.voiceAssetId!)}>
          {playingId === beat.voiceAssetId ? '停止试听' : '试听配音'}
        </button>
      )}
      <Field name="读后去向">
        <select
          value={beat.afterBeat ?? 'next'}
          onChange={(event) =>
            onChange({
              afterBeat: event.currentTarget.value as NonNullable<DialogueBeat['afterBeat']>,
            })
          }
        >
          <option value="next">下一句</option>
          <option value="close">关闭阅读框</option>
          <option value="choices">展开选项</option>
        </select>
      </Field>
      <h4>显示条件</h4>
      <ConditionFields
        definitions={definitions}
        value={beat.condition}
        onChange={(condition) => onChange({ condition: condition ?? undefined })}
      />
      <h4>读后数值变更</h4>
      <EffectsFields
        definitions={definitions}
        value={beat.effects}
        onChange={(effects) => onChange({ effects })}
      />
      <button type="button" className="danger" onClick={onDelete}>
        删除节拍
      </button>
    </section>
  );
}

export function createDialogueStyle(
  source = DEFAULT_DIALOGUE_STYLE,
  nameOverride?: string,
): DialogueStyle {
  return {
    ...source,
    id: uid(),
    name:
      nameOverride ??
      (source === DEFAULT_DIALOGUE_STYLE ? '新阅读框' : source.name.slice(0, 76) + ' 副本'),
  };
}

export function DialogueDesignOverlay({
  style,
  beat,
  choices,
  asset,
  onMove,
}: {
  style: DialogueStyle;
  beat?: DialogueBeat;
  choices: string[];
  asset: (id: string) => string;
  onMove: (rect: DialogueStyle['boxRect']) => void;
}) {
  const [draft, setDraft] = useState<DialogueStyle['boxRect']>();
  function start(event: ReactPointerEvent<HTMLButtonElement>) {
    const button = event.currentTarget;
    const stage = button.parentElement?.getBoundingClientRect();
    if (!stage || event.button !== 0) return;
    event.stopPropagation();
    button.setPointerCapture(event.pointerId);
    const initial = style.boxRect;
    let latest = initial;
    const { clientX, clientY } = event;
    const move = (event: PointerEvent) => {
      latest = {
        ...initial,
        x: Math.min(
          1 - initial.width,
          Math.max(0, initial.x + (event.clientX - clientX) / stage.width),
        ),
        y: Math.min(
          1 - initial.height,
          Math.max(0, initial.y + (event.clientY - clientY) / stage.height),
        ),
      };
      setDraft(latest);
    };
    const finish = (event: PointerEvent) => {
      button.removeEventListener('pointermove', move);
      button.removeEventListener('pointerup', finish);
      button.removeEventListener('pointercancel', finish);
      setDraft(undefined);
      if (event.type === 'pointerup' && latest !== initial) onMove(latest);
    };
    button.addEventListener('pointermove', move);
    button.addEventListener('pointerup', finish);
    button.addEventListener('pointercancel', finish);
  }
  const boxRect = draft ?? style.boxRect;
  return (
    <>
      <DialogueOverlay
        style={{ ...style, boxRect }}
        beat={beat}
        asset={asset}
        preview
        choices={
          choices.length
            ? choices.map((label, index) => (
                <button
                  type="button"
                  disabled
                  key={index}
                  style={dialogueChoiceStyle(style, asset)}
                >
                  {label}
                </button>
              ))
            : undefined
        }
      />
      <button
        type="button"
        className="interaction-dialogue-outline"
        style={dialogueRectStyle(boxRect)}
        aria-label="拖动阅读框"
        onPointerDown={start}
      />
    </>
  );
}
