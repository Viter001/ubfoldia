import test from 'node:test';
import assert from 'node:assert/strict';
import { createInteractionSession, nextDialogueBeat } from '../src/core/interaction-runtime.ts';
import { dialogueStyleFor, DEFAULT_DIALOGUE_STYLE, typewriterDelay } from '../src/core/dialogue.ts';
import type { Page } from '../src/core/project.ts';

test('dialogue skips hidden beats and treats explicit default independently of the first style', () => {
  const page: Pick<Page, 'dialogue'> = {
    dialogue: {
      enabled: true,
      beats: [
        {
          id: 'hidden',
          speaker: '',
          text: '隐藏',
          condition: { match: 'all', rules: [{ variableId: 'unlock', op: 'eq', value: true }] },
        },
        { id: 'shown', speaker: '作者', text: '可见' },
      ],
    },
  };
  assert.equal(nextDialogueBeat(page, createInteractionSession()), 1);
  const style = { ...DEFAULT_DIALOGUE_STYLE, id: 'first' };
  assert.equal(dialogueStyleFor(page.dialogue, [style]), style);
  assert.equal(
    dialogueStyleFor({ ...page.dialogue, styleId: null }, [style]),
    DEFAULT_DIALOGUE_STYLE,
  );
});

test('typewriter slows at punctuation and zero speed reveals immediately', () => {
  assert.equal(typewriterDelay('甲', 20), 50);
  assert.equal(typewriterDelay('。', 20), 150);
  assert.equal(typewriterDelay('，', 20), 100);
  assert.equal(typewriterDelay('。', 0), 0);
});
