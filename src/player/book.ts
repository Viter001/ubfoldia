import type { ExportBook } from '../core/export-work';
import type { Project } from '../core/project';

// Restore editor-only defaults in memory so both playback shells can sample the same scene.
export function toRuntimeProject(book: ExportBook): Project {
  return {
    schemaVersion: 1,
    assetBins: [],
    id: book.id,
    name: book.name,
    revision: book.revision,
    width: book.width,
    height: book.height,
    startPageId: book.startPageId,
    pages: book.pages.map((page) => ({
      id: page.id,
      name: page.name,
      position: { x: 0, y: 0 },
      markers: [],
      ...(page.minimumDuration === undefined ? {} : { minimumDuration: page.minimumDuration }),
      layers: page.layers.map((layer) => ({ ...layer, groupId: null })),
      exits: page.exits.map((exit) => ({ ...exit })),
      music: null,
      voice: null,
      objectTracks: page.objectTracks.map((track) => ({ ...track, locked: false })),
      audioTracks: page.audioTracks.map((track) => ({ ...track, locked: false })),
      audioClips: page.audioClips.map((clip) => ({ ...clip, groupId: null })),
      transition: page.transition,
      background: page.background,
    })),
    assets: book.assets.map((asset) => ({
      ...asset,
      name: asset.path.slice(asset.path.lastIndexOf('/') + 1),
    })),
  };
}
