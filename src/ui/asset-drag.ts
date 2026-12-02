export const ASSET_MIME = 'application/x-ubfoldia-asset';
export const IMAGE_MIME = 'application/x-ubfoldia-image';
export const AUDIO_MIME = 'application/x-ubfoldia-audio';
export const ASSETS_MIME = 'application/x-ubfoldia-assets';

export function dragAssetId(transfer: DataTransfer) {
  return (
    transfer.getData(ASSET_MIME) ||
    transfer.getData(IMAGE_MIME) ||
    transfer.getData(AUDIO_MIME) ||
    transfer.getData('text/plain')
  );
}
export function isAssetDrag(transfer: DataTransfer) {
  return [ASSET_MIME, IMAGE_MIME, AUDIO_MIME].some((type) => transfer.types.includes(type));
}
