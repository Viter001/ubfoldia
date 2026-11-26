import assert from 'node:assert/strict';
import test from 'node:test';
import { createProject } from '../src/core/project.ts';
import { waveform } from '../src/ui/TimelineWaveform.tsx';

test('waveform retries failed reads and shares pending and successful decodes', async (context) => {
  const project = createProject('波形', 1280, 720);
  const fetchAudio = context.mock.method(globalThis, 'fetch', async () => new Response('audio'));
  fetchAudio.mock.mockImplementationOnce(async () => new Response(null, { status: 404 }));
  const original = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
  class TestAudioContext {
    async decodeAudioData() {
      return { getChannelData: () => new Float32Array(144).fill(0.5) };
    }
    async close() {}
  }
  Object.defineProperty(globalThis, 'AudioContext', {
    value: TestAudioContext,
    configurable: true,
  });
  try {
    await assert.rejects(waveform(project, 'sound'), /音频素材不可读取/);
    const retry = waveform(project, 'sound');
    assert.equal(waveform(project, 'sound'), retry);
    assert.deepEqual(await retry, Array(72).fill(0.5));
    assert.equal(waveform(project, 'sound'), retry);
    assert.equal(fetchAudio.mock.callCount(), 2);
  } finally {
    if (original) Object.defineProperty(globalThis, 'AudioContext', original);
    else Reflect.deleteProperty(globalThis, 'AudioContext');
  }
});
