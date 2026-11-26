import test from 'node:test';
import assert from 'node:assert/strict';
import { BinaryMediaDecoder, type DecodeRequest } from '../src/electron/media-decoder.ts';

test('binary media decoder sends isolated Uint8Array payloads and resolves image and audio metadata', async () => {
  const sent: DecodeRequest[] = [];
  let decoder: BinaryMediaDecoder;
  decoder = new BinaryMediaDecoder({
    send: (request) => {
      sent.push(request);
      if (request.kind === 'image') {
        queueMicrotask(() =>
          decoder.handleMessage({ id: request.id, ok: true, result: { width: 320, height: 240 } }),
        );
      } else {
        queueMicrotask(() =>
          decoder.handleMessage({ id: request.id, ok: true, result: { duration: 1.75 } }),
        );
      }
    },
  });

  // Small Buffer shares Node's 8 KB pool; the transmitted Uint8Array must be isolated.
  const pooled = Buffer.from([1, 2, 3, 4]);
  const image = await decoder.decodeImage(pooled, 'image/png');
  const audio = await decoder.decodeAudio(pooled, 'audio/wav');

  assert.deepEqual(image, { width: 320, height: 240 });
  assert.deepEqual(audio, { duration: 1.75 });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].bytes.byteLength, 4);
  assert.equal(sent[0].bytes.buffer.byteLength, 4);
  assert.equal(sent[1].bytes.buffer.byteLength, 4);
  assert.equal(decoder.pendingCount, 0);
});

test('binary media decoder settles pending work on error, timeout, and decoder loss', async () => {
  const sent: DecodeRequest[] = [];
  let available = true;
  const decoder = new BinaryMediaDecoder({
    send: (request) => {
      sent.push(request);
    },
    isAvailable: () => available,
    timeoutMs: 25,
  });

  const failed = decoder.decodeImage(Buffer.from([1, 2]), 'image/png');
  decoder.handleMessage({ id: sent[0].id, ok: false, error: 'corrupt image' });
  await assert.rejects(failed, /corrupt image/);
  assert.equal(decoder.pendingCount, 0);

  const timedOut = decoder.decodeAudio(Buffer.from([3, 4]), 'audio/wav');
  await assert.rejects(timedOut, /超时/);
  assert.equal(decoder.pendingCount, 0);

  const inFlight = decoder.decodeImage(Buffer.from([5, 6]), 'image/webp');
  decoder.failAll('媒体解码进程意外退出');
  await assert.rejects(inFlight, /媒体解码进程意外退出/);
  assert.equal(decoder.pendingCount, 0);
  await assert.rejects(
    decoder.decodeAudio(Buffer.from([7, 8]), 'audio/mpeg'),
    /媒体解码进程意外退出/,
  );

  available = false;
  const unavailable = new BinaryMediaDecoder({ send: () => {}, isAvailable: () => available });
  await assert.rejects(
    unavailable.decodeImage(Buffer.from([1]), 'image/png'),
    /媒体解码窗口不可用/,
  );
});
