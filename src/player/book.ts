import type { ExportBook } from '../core/export-work';
import type { Project } from '../core/project';

// Restore editor-only defaults in memory so both playback shells can sample the same scene.
export function toRuntimeProject(book: ExportBook): Project {
  return {
    schemaVersion: 1,
    assetBins: [],
    variables: book.variables ?? [],
    dialogueStyles: book.dialogueStyles ?? [],
    id: book.id,
    name: book.name,
    revision: book.revision,
    width: book.width,
    height: book.height,
    startPageId: book.startPageId,
    // Cards travel without authoring geometry; the reader only needs the
    // channel decision, level, loop and fade timings.
    audioCues: (book.audioCues ?? []).map((cue) => ({ ...cue, x: 0, y: 0, width: 320 })),
    pages: book.pages.map((page) => ({
      id: page.id,
      name: page.name,
      position: { x: 0, y: 0 },
      markers: (page.interactionMarkers ?? []).map((marker) => ({
        ...marker,
        label: '标记',
        color: '#ffd166',
        note: '',
      })),
      ...(page.entryGuard ? { entryGuard: page.entryGuard } : {}),
      ...(page.dialogue ? { dialogue: page.dialogue } : {}),
      ...(page.hotspots ? { hotspots: page.hotspots } : {}),
      ...(page.interactionGraph
        ? {
            interactionGraph: {
              nodes: page.interactionGraph.nodes.map((node) => ({ ...node, x: 0, y: 0 })),
              edges: page.interactionGraph.edges,
            },
          }
        : {}),
      ...(page.minimumDuration === undefined ? {} : { minimumDuration: page.minimumDuration }),
      layers: page.layers.map((layer) => ({ ...layer, groupId: null })),
      exits: page.exits.map((exit) => ({ ...exit })),
      music: null,
      voice: null,
      objectTracks: page.objectTracks.map((track) => ({ ...track, locked: false })),
      audioTracks: page.audioTracks.map((track) => ({ ...track, locked: false })),
      audioClips: page.audioClips.map((clip) => ({ ...clip, groupId: null })),
      ...(page.globalAudio === undefined
        ? {}
        : {
            globalAudio: {
              ...(page.globalAudio.bgm === undefined ? {} : { bgm: { ...page.globalAudio.bgm } }),
              ...(page.globalAudio.ambience === undefined
                ? {}
                : { ambience: { ...page.globalAudio.ambience } }),
            },
          }),
      transition: page.transition,
      background: page.background,
      // M4.1 高级背景与页尾行为是编辑器/阅读器共享字段；旧导出页没有键时
      // 继续省略，保持旧工程运行快照的精确形状。
      ...(page.backgroundStyle === undefined ? {} : { backgroundStyle: page.backgroundStyle }),
      ...(page.endBehavior === undefined ? {} : { endBehavior: page.endBehavior }),
    })),
    assets: book.assets.map((asset) => ({
      ...asset,
      name: asset.path.slice(asset.path.lastIndexOf('/') + 1),
    })),
  };
}
