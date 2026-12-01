import { toRuntimeProject } from './book';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Player, type ResolveAsset } from './Playback';
import type { ExportBook } from '../core/export-work';
import type { Project } from '../core/project';

declare global {
  interface Window {
    UBFOLDIA_BOOK?: ExportBook;
  }
}

const resolveAssetUrl: ResolveAsset = (project, id) => {
  const asset = project.assets.find((entry) => entry.id === id);
  return asset ? './' + asset.path : '';
};

function Reader({ project }: { project: Project }) {
  const [started, setStarted] = useState(false);
  return started && project.startPageId ? (
    <Player
      snapshot={project}
      startId={project.startPageId}
      resolveAssetUrl={resolveAssetUrl}
      reader
    />
  ) : (
    <div className="cover">
      <h1>{project.name}</h1>
      <button type="button" onClick={() => setStarted(true)}>
        开始阅读
      </button>
    </div>
  );
}

const root = createRoot(document.getElementById('reader')!);
const book = window.UBFOLDIA_BOOK;
if (book && book.startPageId && book.pages.some((page) => page.id === book.startPageId)) {
  document.title = book.name;
  root.render(<Reader project={toRuntimeProject(book)} />);
} else {
  root.render(<p role="alert">作品数据不完整。请完整解压作品文件，再打开 index.html。</p>);
}
