import test from 'node:test';
import assert from 'node:assert/strict';
import { createStateDelivery, isStateSnapshot, type State } from '../src/shared/studio.ts';

function state(sequence?: number): State {
  return {
    project: null,
    root: '',
    dirty: false,
    canUndo: false,
    canRedo: false,
    missing: [],
    approvedRoots: [],
    sequence,
  };
}

test('only a snapshot with a project may replace renderer state', () => {
  assert.equal(isStateSnapshot(state()), true);
  assert.equal(isStateSnapshot({ project: { id: 'p' } }), true);
  assert.equal(isStateSnapshot({ root: '' }), false);
  assert.equal(isStateSnapshot(null), false);
  assert.equal(isStateSnapshot('state'), false);
});

test('the same sequence is delivered once and an older sequence never wins', () => {
  const delivered: State[] = [];
  const deliver = createStateDelivery((value) => delivered.push(value));
  assert.equal(deliver(state(2)), true);
  assert.equal(deliver(state(1)), false);
  assert.equal(deliver(state(2)), false);
  assert.equal(deliver(state(3)), true);
  assert.deepEqual(
    delivered.map((value) => value.sequence),
    [2, 3],
  );
});

test('a state without a sequence is still delivered for compatibility', () => {
  const delivered: State[] = [];
  const deliver = createStateDelivery((value) => delivered.push(value));
  assert.equal(deliver(state()), true);
  assert.equal(deliver(state()), true);
  assert.equal(delivered.length, 2);
});
