export type ImportProgressProps = {
  importBusy?: boolean;
  importHint?: string;
  importPercent?: number | null;
};
export function AssetImportProgress({
  importBusy,
  importHint,
  importPercent,
}: ImportProgressProps) {
  const statusPercent =
    typeof importPercent === 'number' && Number.isFinite(importPercent)
      ? Math.max(0, Math.min(100, importPercent))
      : null;
  return (
    <>
      {' '}
      {importBusy && (importHint || importPercent !== undefined) && (
        <div
          className="asset-import-status"
          role="status"
          aria-live="polite"
          aria-label="素材导入进度"
          data-testid="asset-import-status"
        >
          <span>{importHint || '正在导入素材，请稍候…'}</span>
          <div
            className={'asset-import-track' + (statusPercent === null ? ' indeterminate' : '')}
            role="progressbar"
            aria-label="素材导入进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={statusPercent ?? undefined}
            aria-valuetext={importHint || '正在导入素材'}
          >
            <i
              className="asset-import-fill"
              style={statusPercent === null ? undefined : { width: statusPercent + '%' }}
            />
          </div>
        </div>
      )}
    </>
  );
}
