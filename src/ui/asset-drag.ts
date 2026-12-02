export const ASSET_MIME = 'application/x-ubfoldia-asset';
export const IMAGE_MIME = 'application/x-ubfoldia-image';
export const AUDIO_MIME = 'application/x-ubfoldia-audio';
export const ASSETS_MIME = 'application/x-ubfoldia-assets';

export function dragAssetId(transfer: Pick<DataTransfer, 'getData'>) {
  return (
    transfer.getData(ASSET_MIME) ||
    transfer.getData(IMAGE_MIME) ||
    transfer.getData(AUDIO_MIME) ||
    transfer.getData('text/plain')
  );
}
// Chromium protects the drag data store during dragover. Only the source
// window knows the active asset until the actual drop exposes its payload.
let activeDragAssetId = '';
export function setActiveDragAsset(id: string) {
  activeDragAssetId = id;
}
export function clearActiveDragAsset() {
  activeDragAssetId = '';
}
export function previewDragAssetId(transfer: Pick<DataTransfer, 'getData'>) {
  return activeDragAssetId || dragAssetId(transfer);
}
export function isAssetDrag(transfer: DataTransfer) {
  return [ASSET_MIME, IMAGE_MIME, AUDIO_MIME].some((type) => transfer.types.includes(type));
}
