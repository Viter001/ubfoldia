import { useEffect, useRef, useState } from 'react';
import type { Project } from '../core/project';
import type { WorkFormat, WorkReport, WorkResult } from '../shared/work-export';
import type { StudioAction, StudioPayload, StudioValue } from './api';

async function request<A extends StudioAction>(
  action: A,
  ...args: undefined extends StudioPayload<A>
    ? [payload?: StudioPayload<A>]
    : [payload: StudioPayload<A>]
): Promise<StudioValue<A>> {
  const response = await window.studio.invoke(action, ...args);
  if (!response.ok) throw Error(response.error);
  return response.value;
}

export function WorkExportDialog({
  project,
  onClose,
  onLocate,
}: {
  project: Project;
  onClose: () => void;
  onLocate: (pageId: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [format, setFormat] = useState<WorkFormat>('directory');
  const [report, setReport] = useState<WorkReport>();
  const [picked, setPicked] = useState(false);
  const [result, setResult] = useState<WorkResult>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    let active = true;
    request('work-preview')
      .then((value) => {
        if (active) setReport(value);
      })
      .catch((err: Error) => {
        if (active) setError(err.message);
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
      element.close();
    };
  }, []);
  async function perform(action: () => Promise<void>) {
    setError('');
    setBusy(true);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  function choose() {
    void perform(async () => {
      const selected = await request('work-target', { format });
      if (selected) {
        setReport(selected);
        setPicked(true);
      }
    });
  }
  function finish(saveFirst: boolean) {
    if (!report?.token) return;
    const token = report.token;
    void perform(async () => {
      try {
        setResult(await request('work-export', { token, saveFirst }));
      } catch (err) {
        setPicked(false);
        try {
          setReport(await request('work-preview'));
        } catch {
          setReport(undefined);
        }
        throw err;
      }
    });
  }
  const blocked = !!report?.issues.some((issue) => issue.severity === 'error');
  return (
    <dialog
      ref={dialog}
      className="modal export-dialog"
      aria-labelledby="export-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <h2 id="export-title">{result ? '作品已导出' : '导出作品'}</h2>
      {result ? (
        <>
          <p>
            {project.name} · {result.pages} 页 · {result.assets} 个素材 ·{' '}
            {new Intl.NumberFormat('zh-CN').format(result.bytes)} 字节
          </p>
          <p className="export-path">{result.path}</p>
          <p>
            {format === 'zip'
              ? '完整解压 ZIP 后，打开 index.html 开始阅读。'
              : '打开目录中的 index.html 开始阅读。'}
          </p>
        </>
      ) : (
        <>
          <fieldset disabled={busy}>
            <legend>交付格式</legend>
            {(['directory', 'zip'] as const).map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="export-format"
                  checked={value === format}
                  onChange={() => {
                    setFormat(value);
                    setPicked(false);
                    setReport(undefined);
                    void perform(async () => setReport(await request('work-preview')));
                  }}
                />
                {value === 'directory' ? '网页目录' : '网页压缩包（.zip）'}
              </label>
            ))}
          </fieldset>
          {report?.issues.length ? (
            <ul className="export-issues">
              {report.issues.map((issue, index) => (
                <li key={index}>
                  <strong>{issue.severity === 'error' ? '阻断' : '提醒'}</strong>
                  <span>{issue.message}</span>
                  {issue.pageId && project.pages.some((p) => p.id === issue.pageId) && (
                    <button disabled={busy} type="button" onClick={() => onLocate(issue.pageId!)}>
                      定位页面
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            report && <p>预检通过，可以导出。</p>
          )}
          {report?.target && <p className="export-path">{report.target}</p>}
        </>
      )}
      {busy && <p role="status">正在处理…</p>}
      {error && <p role="alert">{error}</p>}
      <div className="row end">
        <button disabled={busy} type="button" onClick={onClose}>
          {result ? '关闭' : '取消'}
        </button>
        {result ? (
          <button
            disabled={busy}
            type="button"
            onClick={() =>
              void perform(async () => {
                await request('work-reveal');
              })
            }
          >
            打开所在文件夹
          </button>
        ) : (
          <>
            <button disabled={busy || (blocked && !picked)} type="button" onClick={choose}>
              {picked ? '更改位置' : '选择导出位置…'}
            </button>
            {report?.token && !blocked && (
              <>
                {report.dirty && (
                  <button disabled={busy} type="button" onClick={() => finish(true)}>
                    先保存再导出
                  </button>
                )}
                <button
                  className="primary"
                  disabled={busy}
                  type="button"
                  onClick={() => finish(false)}
                >
                  {report.dirty ? '仅按当前状态导出' : '确认导出'}
                </button>
              </>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}
