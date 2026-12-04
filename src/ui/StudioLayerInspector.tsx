import { useState, useEffect, type ReactNode } from 'react';
import type { Asset } from '../core/project';
import type { StudioLayer } from '../core/studio-model';

export function StudioField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="studio-field">
      <span>{label}</span>
      {children}
    </label>
  );
}
export function StudioNumber({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  precision,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  min?: number;
  max?: number;
  step?: number;
  precision?: number;
}) {
  const display = String(precision === undefined ? value : Number(value.toFixed(precision)));
  const [text, setText] = useState(display);
  useEffect(() => setText(display), [display]);
  return (
    <StudioField label={label}>
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        onBlur={() => {
          const n = Number(text);
          if (text.trim() && Number.isFinite(n)) {
            const bounded = Math.max(min ?? -Infinity, Math.min(max ?? Infinity, n));
            const next = precision === undefined ? bounded : Number(bounded.toFixed(precision));
            if (next !== Number(display)) onChange(next);
            setText(String(next));
          } else setText(display);
        }}
      />
    </StudioField>
  );
}
function Color({
  label,
  value,
  onChange,
  optional = false,
}: {
  label: string;
  value: string | null;
  onChange: (s: string | null) => void;
  optional?: boolean;
}) {
  return (
    <div className="studio-color">
      <StudioField label={label}>
        <input
          type="color"
          value={value || '#ffffff'}
          disabled={!value && optional}
          onChange={(e) => onChange(e.target.value)}
        />
      </StudioField>
      {optional && (
        <input
          type="checkbox"
          aria-label={'启用' + label}
          checked={!!value}
          onChange={(e) => onChange(e.target.checked ? '#ffffff' : null)}
        />
      )}
    </div>
  );
}
export function StudioTextInput({
  label,
  value,
  onChange,
  maxLength = 300,
  multiline = false,
}: {
  label: string;
  value: string;
  onChange: (s: string) => void;
  maxLength?: number;
  multiline?: boolean;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const props = {
    value: text,
    maxLength,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setText(e.target.value),
    onBlur: () => {
      if (value !== text) onChange(text);
    },
  };
  return (
    <StudioField label={label}>
      {multiline ? (
        <textarea {...props} />
      ) : (
        <input
          {...props}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
      )}
    </StudioField>
  );
}
export function StudioLayerInspector({
  layer,
  assets,
  missing,
  replace,
}: {
  layer: StudioLayer;
  assets: Asset[];
  missing: string[];
  replace: (next: StudioLayer) => void;
}) {
  const update = (patch: Partial<StudioLayer>) => replace({ ...layer, ...patch } as StudioLayer);
  return (
    <fieldset disabled={layer.locked} className="studio-inspector-fields">
      <StudioTextInput
        label="图层名称"
        value={layer.name}
        onChange={(name) => update({ name: name.trim() || layer.name })}
      />
      <div className="studio-pairs studio-transform-fields">
        {(
          [
            ['x', 'X', -100000, 100000],
            ['y', 'Y', -100000, 100000],
            ['width', '宽', 0.1, 20000],
            ['height', '高', 0.1, 20000],
            ['rotation', '旋转 °', -3600, 3600],
          ] as const
        ).map(([key, label, min, max]) => (
          <StudioNumber
            key={key}
            label={label}
            min={min}
            max={max}
            step={0.01}
            precision={2}
            value={layer[key]}
            onChange={(n) => update({ [key]: n })}
          />
        ))}
        <StudioNumber
          label="不透明度 %"
          min={0}
          max={100}
          value={Math.round(layer.opacity * 100)}
          onChange={(n) => update({ opacity: n / 100 })}
        />
      </div>
      <div className="studio-actions">
        <button aria-pressed={layer.flipX} onClick={() => update({ flipX: !layer.flipX })}>
          水平翻转
        </button>
        <button aria-pressed={layer.flipY} onClick={() => update({ flipY: !layer.flipY })}>
          垂直翻转
        </button>
      </div>
      <StudioField label="混合模式">
        <select
          value={layer.blendMode}
          onChange={(e) => update({ blendMode: e.target.value as StudioLayer['blendMode'] })}
        >
          {Object.entries({
            normal: '正常',
            multiply: '正片叠底',
            screen: '滤色',
            overlay: '叠加',
          }).map(([v, t]) => (
            <option key={v} value={v}>
              {t}
            </option>
          ))}
        </select>
      </StudioField>
      <details>
        <summary>调色</summary>
        <div className="studio-pairs">
          {(['brightness', 'contrast', 'saturation', 'temperature'] as const).map((key, i) => (
            <StudioNumber
              key={key}
              label={['亮度', '对比度', '饱和度', '色温'][i]}
              min={-100}
              max={100}
              value={layer.adjustments[key]}
              onChange={(n) => update({ adjustments: { ...layer.adjustments, [key]: n } })}
            />
          ))}
        </div>
      </details>
      {layer.type === 'image' && (
        <>
          <StudioField label="源图">
            <select
              value={layer.assetId}
              onChange={(e) =>
                replace({ ...layer, assetId: e.target.value, hasMask: false, crop: null })
              }
            >
              {(!assets.some((a) => a.id === layer.assetId) || missing.includes(layer.assetId)) && (
                <option value={layer.assetId}>源图缺失 · 重新指定</option>
              )}
              {assets
                .filter((a) => a.kind === 'image' && !missing.includes(a.id))
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </select>
          </StudioField>
          <details>
            <summary>源图裁剪</summary>
            <div className="studio-pairs">
              {(['left', 'top', 'right', 'bottom'] as const).map((edge, i) => {
                const crop = layer.crop ?? { left: 0, top: 0, right: 1, bottom: 1 };
                return (
                  <StudioNumber
                    key={edge}
                    label={['左界 %', '上界 %', '右界 %', '下界 %'][i]}
                    value={Math.round(crop[edge] * 100)}
                    min={0}
                    max={100}
                    onChange={(n) => {
                      const next = { ...crop, [edge]: n / 100 };
                      if (next.right > next.left && next.bottom > next.top)
                        replace({ ...layer, crop: next });
                    }}
                  />
                );
              })}
            </div>
            <button onClick={() => replace({ ...layer, crop: null })}>重置裁剪</button>
          </details>
        </>
      )}
      {layer.type === 'shape' && (
        <>
          <StudioField label="形状">
            <select
              value={layer.shape}
              onChange={(e) => replace({ ...layer, shape: e.target.value as typeof layer.shape })}
            >
              {Object.entries({
                rect: '矩形',
                'rounded-rect': '圆角矩形',
                ellipse: '椭圆',
                line: '直线',
                arrow: '箭头',
              }).map(([v, t]) => (
                <option key={v} value={v}>
                  {t}
                </option>
              ))}
            </select>
          </StudioField>
          <Color
            optional
            label="填充"
            value={layer.fill}
            onChange={(fill) => replace({ ...layer, fill })}
          />
          <Color
            optional
            label="描边"
            value={layer.stroke}
            onChange={(stroke) => replace({ ...layer, stroke })}
          />
          <StudioNumber
            label="线宽"
            min={0}
            max={64}
            value={layer.strokeWidth}
            onChange={(strokeWidth) => replace({ ...layer, strokeWidth })}
          />
          {layer.shape === 'rounded-rect' && (
            <StudioNumber
              label="圆角"
              min={0}
              max={1024}
              value={layer.cornerRadius}
              onChange={(cornerRadius) => replace({ ...layer, cornerRadius })}
            />
          )}
        </>
      )}
      {layer.type === 'text' &&
        (() => {
          const style = layer.style;
          const patch = (changes: Partial<typeof style>) =>
            replace({ ...layer, style: { ...style, ...changes } });
          return (
            <>
              <StudioTextInput
                label="文字内容"
                multiline
                maxLength={10000}
                value={style.text}
                onChange={(text) => patch({ text })}
              />
              <StudioTextInput
                label="字体"
                value={style.fontFamily}
                onChange={(fontFamily) => patch({ fontFamily: fontFamily || 'sans-serif' })}
              />
              <div className="studio-pairs">
                <StudioNumber
                  label="字号"
                  value={style.fontSize}
                  min={1}
                  max={500}
                  onChange={(fontSize) => patch({ fontSize })}
                />
                <StudioNumber
                  label="行距"
                  value={style.lineHeight}
                  min={0.5}
                  max={5}
                  step={0.1}
                  onChange={(lineHeight) => patch({ lineHeight })}
                />
                <StudioNumber
                  label="字间距"
                  value={style.letterSpacing}
                  min={-10}
                  max={100}
                  onChange={(letterSpacing) => patch({ letterSpacing })}
                />
                <StudioNumber
                  label="文字描边宽"
                  value={style.strokeWidth}
                  min={0}
                  max={24}
                  onChange={(strokeWidth) => patch({ strokeWidth })}
                />
              </div>
              <Color
                label="文字颜色"
                value={style.color}
                onChange={(color) => patch({ color: color! })}
              />
              <Color
                optional
                label="文字描边"
                value={style.strokeColor}
                onChange={(strokeColor) => patch({ strokeColor })}
              />
              <StudioField label="对齐">
                <select
                  value={style.align}
                  onChange={(e) => patch({ align: e.target.value as typeof style.align })}
                >
                  <option value="left">左对齐</option>
                  <option value="center">居中</option>
                  <option value="right">右对齐</option>
                </select>
              </StudioField>
              <label>
                <input
                  type="checkbox"
                  checked={style.fontWeight === 'bold'}
                  onChange={(e) => patch({ fontWeight: e.target.checked ? 'bold' : 'normal' })}
                />{' '}
                粗体
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={!!style.shadow}
                  onChange={(e) =>
                    patch({
                      shadow: e.target.checked
                        ? { color: '#222222', blur: 3, offsetX: 2, offsetY: 2 }
                        : null,
                    })
                  }
                />{' '}
                投影
              </label>
              {style.shadow && (
                <>
                  <Color
                    label="投影色"
                    value={style.shadow.color}
                    onChange={(color) => patch({ shadow: { ...style.shadow!, color: color! } })}
                  />
                  <div className="studio-pairs">
                    {(['blur', 'offsetX', 'offsetY'] as const).map((k, i) => (
                      <StudioNumber
                        key={k}
                        label={['模糊', '水平偏移', '垂直偏移'][i]}
                        value={style.shadow![k]}
                        min={k === 'blur' ? 0 : -128}
                        max={128}
                        onChange={(v) => patch({ shadow: { ...style.shadow!, [k]: v } })}
                      />
                    ))}
                  </div>
                </>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={!!style.box}
                  onChange={(e) =>
                    patch({
                      box: e.target.checked
                        ? {
                            fill: '#faf4de',
                            stroke: null,
                            strokeWidth: 1,
                            radius: 4,
                            paddingX: 8,
                            paddingY: 4,
                          }
                        : null,
                    })
                  }
                />{' '}
                文字底框
              </label>
              {style.box && (
                <>
                  <Color
                    optional
                    label="底框填充"
                    value={style.box.fill}
                    onChange={(fill) => patch({ box: { ...style.box!, fill } })}
                  />
                  <Color
                    optional
                    label="底框描边"
                    value={style.box.stroke}
                    onChange={(stroke) => patch({ box: { ...style.box!, stroke } })}
                  />
                  <div className="studio-pairs">
                    {(['strokeWidth', 'radius', 'paddingX', 'paddingY'] as const).map((k, i) => (
                      <StudioNumber
                        key={k}
                        label={['底框线宽', '底框圆角', '水平留白', '垂直留白'][i]}
                        value={style.box![k]}
                        min={0}
                        max={k === 'strokeWidth' ? 24 : 256}
                        onChange={(v) => patch({ box: { ...style.box!, [k]: v } })}
                      />
                    ))}
                  </div>
                </>
              )}
            </>
          );
        })()}
    </fieldset>
  );
}
