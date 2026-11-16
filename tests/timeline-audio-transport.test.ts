import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandService, createProject } from '../src/core/project';
import { playTimelineSound } from '../src/ui/timeline-sound';

test('ending a trimmed or looping clip stops only that voice; mute and seek survive mixing', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const service = new CommandService(createProject('混音', 800, 600));
  const pageId = service.execute({ type: 'page.add', name: '试听' }).id!;
  const asset = {
    id: 'sound',
    kind: 'audio' as const,
    name: '音频',
    path: 'assets/s.mp3',
    mime: 'audio/mpeg',
    duration: 20,
  };
  service.execute({ type: 'asset.add', asset });
  const tracks = service.project.pages[0].audioTracks;
  for (const [i, duration] of [2, 4, 6].entries()) {
    service.execute({
      type: 'audio.add',
      pageId,
      assetId: asset.id,
      trackId: tracks[i].id,
      at: 0,
      duration,
      loop: i === 0,
    });
  }
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'audio',
    trackId: tracks[2].id,
    patch: { muted: true },
  });
  const voices: FakeAudio[] = [];
  class FakeAudio {
    paused = false;
    currentTime = 0;
    volume = 1;
    loop = false;
    constructor() {
      voices.push(this);
    }
    async play() {}
    pause() {
      this.paused = true;
    }
    removeAttribute() {}
    load() {}
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'Audio');
  Object.defineProperty(globalThis, 'Audio', { value: FakeAudio, configurable: true });
  try {
    const stop = playTimelineSound(service.project, service.project.pages[0], 1, assert.fail);
    assert.equal(voices.length, 2);
    assert.equal(voices[0].currentTime, 1);
    t.mock.timers.tick(1100);
    assert.deepEqual(
      voices.map((v) => v.paused),
      [true, false],
    );
    t.mock.timers.tick(2000);
    assert.deepEqual(
      voices.map((v) => v.paused),
      [true, true],
    );
    stop();
  } finally {
    if (previous) Object.defineProperty(globalThis, 'Audio', previous);
    else Reflect.deleteProperty(globalThis, 'Audio');
  }
});
