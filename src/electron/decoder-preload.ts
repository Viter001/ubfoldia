import { ipcRenderer } from 'electron';
import type { DecodeRequest } from './media-decoder';

async function decodeImage(
  bytes: Uint8Array,
  mime: string,
): Promise<{ width: number; height: number }> {
  const copy = new Uint8Array(bytes);
  const blob = new Blob([copy], { type: mime });
  const bitmap = await createImageBitmap(blob);
  try {
    return { width: bitmap.width, height: bitmap.height };
  } finally {
    bitmap.close();
  }
}

async function decodeAudio(bytes: Uint8Array): Promise<{ duration: number }> {
  const copy = new Uint8Array(bytes);
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(copy.buffer);
    return { duration: decoded.duration };
  } finally {
    await context.close();
  }
}

let activePort: MessagePort | null = null;

ipcRenderer.on('decoder-port', (event) => {
  const port = event.ports[0];
  if (!port) return;
  if (activePort) activePort.onmessage = null;
  activePort = port;
  port.onmessage = async (messageEvent: MessageEvent<DecodeRequest>) => {
    const { id, kind, bytes, mime } = messageEvent.data;
    try {
      const result = kind === 'image' ? await decodeImage(bytes, mime) : await decodeAudio(bytes);
      port.postMessage({ id, ok: true, result });
    } catch (error) {
      port.postMessage({
        id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
  port.start();
});
