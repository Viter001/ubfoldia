import type { ImportView } from './import-flow';
import { importProgressLabel, importProgressPercent } from './import-flow';

/**
 * Shared import status shown above both the flow and page workspaces. It is
 * deliberately rendered by App rather than inside either workspace so the
 * same run stays visible when the user switches views.
 */
export function ImportProgress({ view }: { view: ImportView }) {
  if (!view.busy) return null;
  const percent = importProgressPercent(view);
  const label = importProgressLabel(view);
  return (
    <div className="import-progress" role="status" aria-live="polite" aria-label="素材导入进度">
      <div className="import-progress-head">
        <span>{label}</span>
        {percent !== null && <span className="import-progress-percent">{percent}%</span>}
      </div>
      <div
        className={`import-progress-track${percent === null ? ' indeterminate' : ''}`}
        role="progressbar"
        aria-label="素材导入进度"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        aria-valuetext={label}
      >
        <div
          className="import-progress-fill"
          style={percent === null ? undefined : { width: `${percent}%` }}
        />
      </div>
      {view.current && (
        <small className="import-progress-current" title={view.current}>
          {view.current}
        </small>
      )}
    </div>
  );
}
