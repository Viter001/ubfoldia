import { useEffect, useMemo, useRef, useState } from 'react';
import {
  PAGE_BACKGROUND_FITS,
  type Page,
  type PageBackgroundStyle,
  type Project,
} from '../core/project';
import { TransitionNumberInput } from './TransitionPresetPicker';

type BackgroundMode = 'solid' | 'gradient' | 'image';
type BackgroundFit = (typeof PAGE_BACKGROUND_FITS)[number];
type GradientStyle = Extract<PageBackgroundStyle, { kind: 'gradient' }>;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** Normalize `#abc` / `abc` / `#AABBCC` to the schema's six-digit hex form. */
export function normalizeHexColor(input: string): string | null {
  let value = input.trim();
  if (!value.startsWith('#')) value = '#' + value;
  if (/^#[0-9a-f]{3}$/i.test(value))
    value =
      '#' +
      value
        .slice(1)
        .split('')
        .map((part) => part + part)
        .join('');
  return HEX_COLOR.test(value) ? value.toLowerCase() : null;
}

/** Stored advanced background mode; absent/null keeps the legacy solid colour. */
export function backgroundModeOf(page: Pick<Page, 'backgroundStyle'>): BackgroundMode {
  return page.backgroundStyle?.kind ?? 'solid';
}

/**
 * Colour block + hex entry sharing one committed value. Text commits only on
 * blur/Enter and rejects anything the page schema would refuse, so a typo never
 * reaches the project or the undo stack.
 */
function BackgroundColorField({
  label,
  value,
  testId,
  onCommit,
}: {
  label: string;
  value: string;
  testId?: string;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const colorInputRef = useRef<HTMLInputElement>(null);
  const committedRef = useRef(value);
  const onCommitRef = useRef(onCommit);
  committedRef.current = value;
  onCommitRef.current = onCommit;
  useEffect(() => setDraft(value), [value]);

  // React maps `onChange` on <input type="color"> to native `input`, which fires
  // continuously while dragging the colour wheel. Commit once on native `change`
  // so dragging never floods the undo stack.
  useEffect(() => {
    const input = colorInputRef.current;
    if (!input) return;
    const handleNativeChange = () => {
      const next = normalizeHexColor(input.value);
      if (!next) return;
      setDraft(next);
      if (next.toLowerCase() !== committedRef.current.toLowerCase()) onCommitRef.current(next);
    };
    input.addEventListener('change', handleNativeChange);
    return () => input.removeEventListener('change', handleNativeChange);
  }, []);

  function commit() {
    const next = normalizeHexColor(draft);
    if (!next) {
      setDraft(value);
      return;
    }
    setDraft(next);
    if (next.toLowerCase() !== value.toLowerCase()) onCommit(next);
  }
  return (
    <div className="field">
      <span>{label}</span>
      <div className="background-color-row">
        <input
          ref={colorInputRef}
          type="color"
          aria-label={label + '色块'}
          value={normalizeHexColor(draft) ?? normalizeHexColor(value) ?? '#ffffff'}
          onChange={(event) => setDraft(event.target.value.toLowerCase())}
        />
        <input
          type="text"
          data-testid={testId}
          aria-label={label + ' Hex'}
          value={draft}
          spellCheck={false}
          onBlur={commit}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
        />
      </div>
    </div>
  );
}

export type PageBackgroundFieldsProps = {
  project: Project;
  page: Page;
  missing?: string[];
  onPatch: (patch: { backgroundStyle?: PageBackgroundStyle | null }) => void;
};

/**
 * 「页面背景」controls of the single 「页面与转场」 inspector (M4.1).
 *
 * Mode switches and an image choice are separated: selecting "图片" without a
 * valid image asset never writes a fake asset id, and the old scene stays
 * visible until a real image is picked. Temporary drafts reset on page change.
 */
export function PageBackgroundFields({
  project,
  page,
  missing,
  onPatch,
}: PageBackgroundFieldsProps) {
  const stored = page.backgroundStyle ?? null;
  const storedMode: BackgroundMode = stored?.kind ?? 'solid';
  const [pendingMode, setPendingMode] = useState<BackgroundMode | null>(null);
  const [pendingImage, setPendingImage] = useState<{
    assetId?: string;
    fit: BackgroundFit;
    opacity: number;
  } | null>(null);
  // Synchronous companion to pendingImage: the fit control must be able to
  // complete the asset write even before React has re-rendered with the draft.
  const pendingAssetRef = useRef<string | undefined>(undefined);
  // Value signature of the page background when entering pendingMode; an
  // external patch or Undo/Redo changes it and resets the uncommitted mode,
  // while identical state snapshots (fresh object refs) keep the draft intact.
  const backgroundSignature = JSON.stringify({ background: page.background, stored });
  const pendingBaselineRef = useRef<string | null>(null);

  useEffect(() => {
    pendingAssetRef.current = undefined;
    pendingBaselineRef.current = null;
    setPendingMode(null);
    setPendingImage(null);
  }, [page.id]);

  useEffect(() => {
    if (pendingMode) {
      const baseline = pendingBaselineRef.current;
      const externalChange = baseline !== null && baseline !== backgroundSignature;
      if (storedMode === pendingMode || externalChange) {
        pendingBaselineRef.current = null;
        setPendingMode(null);
        if (externalChange) {
          pendingAssetRef.current = undefined;
          setPendingImage(null);
        }
      }
    }
    if (stored?.kind === 'image' && pendingAssetRef.current === stored.assetId) {
      pendingAssetRef.current = undefined;
      setPendingImage(null);
    }
  }, [pendingMode, stored, storedMode, backgroundSignature]);

  const mode: BackgroundMode = pendingMode ?? storedMode;
  const imageAssets = useMemo(
    () => project.assets.filter((asset) => asset.kind === 'image'),
    [project.assets],
  );
  useEffect(() => {
    if (
      pendingAssetRef.current &&
      !imageAssets.some((asset) => asset.id === pendingAssetRef.current)
    ) {
      pendingAssetRef.current = undefined;
      setPendingImage(null);
    }
  }, [imageAssets]);
  const storedImage = stored?.kind === 'image' ? stored : null;
  const imageAssetId =
    storedImage?.assetId ?? pendingAssetRef.current ?? pendingImage?.assetId ?? '';
  const selectedAsset = imageAssets.find((asset) => asset.id === imageAssetId) ?? null;
  const isMissingFile = Boolean(selectedAsset && missing?.includes(selectedAsset.id));
  const fit: BackgroundFit = storedImage?.fit ?? pendingImage?.fit ?? 'cover';
  const opacity = storedImage?.opacity ?? pendingImage?.opacity ?? 1;
  const baseColor = HEX_COLOR.test(page.background) ? page.background : '#ffffff';
  const solidColor = stored?.kind === 'solid' ? stored.color : baseColor;
  const gradient: GradientStyle =
    stored?.kind === 'gradient'
      ? stored
      : { kind: 'gradient', mode: 'linear', angle: 90, from: baseColor, to: '#ffffff' };

  function chooseMode(next: BackgroundMode) {
    if (next === mode) return;
    setPendingImage(null);
    pendingAssetRef.current = undefined;
    if (next === storedMode) {
      pendingBaselineRef.current = null;
      setPendingMode(null);
      return;
    }
    pendingBaselineRef.current = backgroundSignature;
    setPendingMode(next);
    if (next === 'solid') {
      onPatch({ backgroundStyle: { kind: 'solid', color: solidColor } });
      return;
    }
    if (next === 'gradient') {
      onPatch({ backgroundStyle: gradient });
      return;
    }
    // Image mode waits for a real asset; until then the old background stays.
  }

  function writeImage(assetId: string, patch: { fit: BackgroundFit; opacity: number }) {
    onPatch({
      backgroundStyle: {
        kind: 'image',
        assetId,
        fit: patch.fit,
        ...(patch.opacity === 1 ? {} : { opacity: patch.opacity }),
      },
    });
  }

  function chooseImage(assetId: string) {
    const asset = imageAssets.find((candidate) => candidate.id === assetId);
    if (!asset) return;
    pendingAssetRef.current = asset.id;
    setPendingImage({ assetId: asset.id, fit, opacity });
    writeImage(asset.id, { fit, opacity });
  }

  function commitFit(next: BackgroundFit) {
    if (storedImage) {
      onPatch({ backgroundStyle: { ...storedImage, fit: next } });
      return;
    }
    // The asset write and this fit click can race across the command round-trip;
    // re-send the complete image style so the latest choice always wins.
    const pendingId = pendingAssetRef.current;
    if (pendingId) writeImage(pendingId, { fit: next, opacity });
    setPendingImage({ assetId: pendingId, fit: next, opacity });
  }

  function commitOpacity(next: number) {
    if (storedImage) {
      onPatch({ backgroundStyle: { ...storedImage, opacity: next } });
      return;
    }
    const pendingId = pendingAssetRef.current;
    if (pendingId) writeImage(pendingId, { fit, opacity: next });
    setPendingImage({ assetId: pendingId, fit, opacity: next });
  }

  function commitGradient(patch: Partial<GradientStyle>) {
    onPatch({ backgroundStyle: { ...gradient, ...patch } });
  }

  return (
    <div className="page-background-fields" data-testid="page-background-fields">
      <label className="field">
        <span>模式</span>
        <select
          data-testid="page-background-mode"
          value={mode}
          onChange={(event) => chooseMode(event.target.value as BackgroundMode)}
        >
          <option value="solid">纯色</option>
          <option value="gradient">渐变</option>
          <option value="image">图片</option>
        </select>
      </label>

      {mode === 'solid' && (
        <BackgroundColorField
          label="颜色"
          value={solidColor}
          testId="page-background-color"
          onCommit={(color) => onPatch({ backgroundStyle: { kind: 'solid', color } })}
        />
      )}

      {mode === 'gradient' && (
        <>
          <label className="field">
            <span>渐变类型</span>
            <select
              data-testid="page-background-gradient-mode"
              value={gradient.mode}
              onChange={(event) =>
                commitGradient({ mode: event.target.value as GradientStyle['mode'] })
              }
            >
              <option value="linear">线性</option>
              <option value="radial">径向</option>
            </select>
          </label>
          {gradient.mode === 'linear' && (
            <label className="field">
              <span>角度</span>
              <TransitionNumberInput
                value={gradient.angle}
                min={0}
                max={360}
                step={1}
                testId="page-background-angle"
                onCommit={(angle) => commitGradient({ angle })}
              />
            </label>
          )}
          <BackgroundColorField
            label="起始色"
            value={gradient.from}
            testId="page-background-from"
            onCommit={(from) => commitGradient({ from })}
          />
          <BackgroundColorField
            label="结束色"
            value={gradient.to}
            testId="page-background-to"
            onCommit={(to) => commitGradient({ to })}
          />
        </>
      )}

      {mode === 'image' && (
        <>
          <label className="field">
            <span>图片素材</span>
            <select
              data-testid="page-background-asset"
              value={selectedAsset?.id ?? ''}
              disabled={!imageAssets.length}
              onChange={(event) => chooseImage(event.target.value)}
            >
              <option value="">{imageAssets.length ? '选择图片素材…' : '暂无图片素材'}</option>
              {imageAssets.map((asset) => (
                <option key={asset.id} value={asset.id}>
                  {asset.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>填充</span>
            <select
              data-testid="page-background-fit"
              value={fit}
              disabled={!imageAssets.length}
              onChange={(event) => commitFit(event.target.value as BackgroundFit)}
            >
              <option value="cover">铺满</option>
              <option value="contain">适配</option>
              <option value="fill">拉伸</option>
            </select>
          </label>
          <label className="field">
            <span>不透明度</span>
            <TransitionNumberInput
              value={opacity}
              min={0}
              max={1}
              step={0.05}
              disabled={!imageAssets.length}
              testId="page-background-opacity"
              onCommit={commitOpacity}
            />
          </label>
          {isMissingFile && (
            <p className="help" role="status" data-testid="page-background-missing">
              背景图片文件在磁盘上缺失（{selectedAsset?.name}），画布与播放将回退到底色。
            </p>
          )}
          {!selectedAsset && <p className="help">选择有效图片后才会写入背景；当前仍显示旧背景。</p>}
        </>
      )}
    </div>
  );
}
