import type { CleanupAssetsPreview } from './api';

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** Preview and confirmation modal before pruning unused project assets and orphan files. */
export function CleanupAssetsDialog({
  preview,
  busy,
  onCancel,
  onConfirm,
}: {
  preview: CleanupAssetsPreview;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const totalCount = preview.unusedAssets.length + preview.orphanFiles.length;
  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-modal="true" aria-label="清理未引用素材">
        <h2>清理未引用素材</h2>
        {totalCount === 0 ? (
          <p>当前工程没有可清理的未使用素材或孤立文件。</p>
        ) : (
          <>
            <p>
              共发现 {preview.unusedAssets.length} 个未在任何页面使用的素材条目，以及{' '}
              {preview.orphanFiles.length} 个仅残留于磁盘的文件，预计释放{' '}
              {formatBytes(preview.totalBytes)}。清理会直接删除磁盘文件且不可撤销。
            </p>
            {preview.dirty && (
              <p className="help">当前工程有未保存修改，确认清理时将一并保存工程。</p>
            )}
            <ul className="asset-cleanup-list">
              {preview.unusedAssets.slice(0, 8).map((item) => (
                <li key={item.id}>
                  <span>{item.name}</span>
                  <small>{formatBytes(item.bytes)}</small>
                </li>
              ))}
              {preview.orphanFiles.slice(0, 8).map((file) => (
                <li key={file.path}>
                  <span>{file.path}（孤立文件）</span>
                  <small>{formatBytes(file.bytes)}</small>
                </li>
              ))}
              {totalCount > 16 && (
                <li>
                  <small>另有 {totalCount - 16} 项未展开…</small>
                </li>
              )}
            </ul>
          </>
        )}
        {preview.protectedCount > 0 && (
          <p className="help">
            另有 {preview.protectedCount}{' '}
            个素材仍在本次撤销/重做历史中被页面引用，已自动保留；保存并重开工程后可再次清理。
          </p>
        )}
        {!!preview.studioProtectedCount && (
          <p className="help">
            另有 {preview.studioProtectedCount}{' '}
            个素材被「素材处理」处理稿引用，已自动保留；删除对应处理稿后才会计入可清理范围。
          </p>
        )}
        <div className="row end">
          <button type="button" disabled={busy} onClick={onCancel}>
            {totalCount === 0 ? '关闭' : '取消'}
          </button>
          {totalCount > 0 && (
            <button type="button" className="danger" disabled={busy} onClick={onConfirm}>
              {busy ? '正在清理…' : preview.dirty ? '保存并清理' : '确认清理'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
