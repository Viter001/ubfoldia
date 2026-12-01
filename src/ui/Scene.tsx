import type { ComponentProps } from 'react';
import { Scene as PlaybackScene, Player as PlaybackPlayer } from '../player/Playback';
import { assetURL } from './api';
import { useShortcutHints } from './useShortcutHints';

export function Scene(props: Omit<ComponentProps<typeof PlaybackScene>, 'resolveAssetUrl'>) {
  return <PlaybackScene {...props} resolveAssetUrl={assetURL} />;
}

type PreviewProps = Pick<
  ComponentProps<typeof PlaybackPlayer>,
  'snapshot' | 'startId' | 'missing'
> & {
  currentRevision: number;
  onClose: () => void;
};
export function Player({ currentRevision, onClose, ...props }: PreviewProps) {
  const hints = useShortcutHints();
  return (
    <PlaybackPlayer
      {...props}
      resolveAssetUrl={assetURL}
      notice={
        currentRevision !== props.snapshot.revision ? '工程已更新，重新预览后生效' : undefined
      }
      headerAction={
        <button {...hints.button('preview.exit', '退出预览')} onClick={onClose}>
          退出预览 {hints.keys('preview.exit')}
        </button>
      }
    />
  );
}
