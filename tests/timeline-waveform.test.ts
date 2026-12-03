import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createProject } from '../src/core/project.ts';
import { peaksFromAudioBuffer, sliceAudioWaveform } from '../src/ui/audio-waveform.ts';
import { TimelineWaveform, waveform } from '../src/ui/TimelineWaveform.tsx';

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

test('waveform peaks reduce channels and crop to the clip source span', () => {
  const buffer = {
    numberOfChannels: 2,
    length: 8,
    getChannelData: (channel: number) =>
      Float32Array.from(
        [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8].map((v) => (channel === 0 ? v : v / 2)),
      ),
  };
  assert.deepEqual(
    peaksFromAudioBuffer(buffer, 2).map((value) => Number(value.toFixed(3))),
    [0.4, 0.8],
  );
  const peaks = [0.1, 0.2, 0.3, 0.4, 0.5];
  assert.deepEqual(sliceAudioWaveform(peaks, 0, 5, 5), peaks);
  assert.deepEqual(sliceAudioWaveform(peaks, 1, 2, 5), [0.2, 0.3]);
  assert.deepEqual(sliceAudioWaveform(peaks, 0, 5, 0), peaks);
});

test('unready or failed waveform reads render a clean centre line instead of nothing', () => {
  const project = createProject('波形回退', 1280, 720);
  const html = renderToStaticMarkup(
    React.createElement(TimelineWaveform, { project, assetId: 'missing' }),
  );
  assert.match(html, /timeline-waveform fallback/);
  assert.match(html, /data-state="loading"/);
  assert.match(html, /<line/);
});
