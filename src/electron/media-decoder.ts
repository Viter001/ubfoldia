import type { MediaDecoder } from './assets';

export type DecodeRequest = {
  id: string;
  kind: 'image' | 'audio';
  bytes: Uint8Array;
  mime: string;
};

export type DecodeResponse =
  | { id: string; ok: true; result: { width: number; height: number } | { duration: number } }
  | { id: string; ok: false; error: string };

export type BinaryMediaDecoderOptions = {
  send: (request: DecodeRequest) => void;
  isAvailable?: () => boolean;
  timeoutMs?: number;
};

type PendingDecode = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

const DEFAULT_DECODE_TIMEOUT_MS = 30_000;

/**
 * Sends raw media bytes over a dedicated binary IPC channel to the hidden
 * decoder window and settles every pending request on reply, timeout, or
 * decoder destruction without registering per-request listeners.
 */
export class BinaryMediaDecoder implements MediaDecoder {
  private readonly pending = new Map<string, PendingDecode>();
  private readonly timeoutMs: number;
  private failureReason: string | null = null;

  constructor(private readonly options: BinaryMediaDecoderOptions) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_DECODE_TIMEOUT_MS;
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  decodeImage(bytes: Buffer, mime: string): Promise<{ width: number; height: number }> {
    return this.request('image', bytes, mime) as Promise<{ width: number; height: number }>;
  }

  decodeAudio(bytes: Buffer, mime: string): Promise<{ duration: number }> {
    return this.request('audio', bytes, mime) as Promise<{ duration: number }>;
  }

  handleMessage(payload: unknown): void {
    if (!payload || typeof payload !== 'object') return;
    const response = payload as Record<string, unknown>;
    if (typeof response.id !== 'string') return;
    const entry = this.pending.get(response.id);
    if (!entry) return;
    this.pending.delete(response.id);
    clearTimeout(entry.timer);
    if (response.ok === true) entry.resolve(response.result);
    else entry.reject(Error(typeof response.error === 'string' ? response.error : '媒体解码失败'));
  }

  failAll(reason: string): void {
    this.failureReason = reason;
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(Error(reason));
    }
  }

  private request(kind: 'image' | 'audio', bytes: Buffer, mime: string): Promise<unknown> {
    if (this.failureReason) return Promise.reject(Error(this.failureReason));
    if (this.options.isAvailable && !this.options.isAvailable()) {
      return Promise.reject(Error('媒体解码窗口不可用'));
    }
    const id = crypto.randomUUID();
    // Copy into an isolated Uint8Array so small Buffers do not expose Node's
    // shared 8 KB slab to Web Audio / ImageBitmap decoding.
    const isolated = new Uint8Array(bytes);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        reject(Error('媒体解码超时'));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.options.send({ id, kind, bytes: isolated, mime });
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error instanceof Error ? error : Error(String(error)));
      }
    });
  }
}
