import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TurnSignal, shouldSignal } from '../public/turn-signal.js';

const turn = (currentPlayerId, phase = 'playing') =>
  ({ playerId: 'ja', phase, game: { currentPlayerId } });
const lobby = { playerId: 'ja', phase: 'lobby', game: null };
const mine = turn('ja');
const other = turn('ktoś');

test('sygnał jest raz na turę, a nie po każdej aktualizacji', () => {
  assert.equal(shouldSignal(other, [mine]), true);
  assert.equal(shouldSignal(mine, [mine]), false);
  assert.equal(shouldSignal(mine, [other]), false);
  assert.equal(shouldSignal(lobby, [mine]), true);
  assert.equal(shouldSignal(turn(null, 'finished'), [mine]), true);
  assert.equal(shouldSignal(other, [turn(null, 'finished')]), false);
});

test('po odświeżeniu strony w swojej turze nie ma sygnału', () => {
  assert.equal(shouldSignal(null, [mine]), false);
  assert.equal(shouldSignal(null, [mine, mine]), false);
});

test('kilka stanów naraz daje najwyżej jeden sygnał i tylko za trwającą turę', () => {
  assert.equal(shouldSignal(mine, [other, mine]), true);
  assert.equal(shouldSignal(other, [mine, mine]), true);
  assert.equal(shouldSignal(other, [mine, other]), false);
  assert.equal(shouldSignal(other, []), false);
});

/** Udawane okno przeglądarki. state: stan dźwięku po resume(). */
function fakeWindow({ vibrate = true, resumed = 'running' } = {}) {
  const calls = { vibrations: 0, contexts: 0, notes: 0 };
  class AudioContext {
    state = 'suspended';
    currentTime = 0;
    destination = {};
    constructor() { calls.contexts += 1; }
    async resume() { this.state = resumed; }
    createGain() {
      return {
        gain: { setValueAtTime() {}, linearRampToValueAtTime() {} },
        connect: (target) => target,
      };
    }
    createOscillator() {
      return { frequency: {}, connect: (target) => target, start() { calls.notes += 1; }, stop() {} };
    }
  }
  const navigator = vibrate ? { vibrate: () => { calls.vibrations += 1; } } : {};
  return { calls, window: { AudioContext, navigator } };
}

test('dźwięk działa dopiero po dotknięciu ekranu, a kontekst powstaje raz', () => {
  const { calls, window } = fakeWindow();
  const signal = new TurnSignal(window);
  signal.play();
  assert.deepEqual(calls, { vibrations: 1, contexts: 0, notes: 0 });
  signal.unlock();
  signal.unlock();
  signal.play();
  assert.deepEqual(calls, { vibrations: 2, contexts: 1, notes: 2 });
});

test('brak wibracji, dźwięku lub zgody nie powoduje błędu', () => {
  for (const window of [
    { navigator: {} },
    fakeWindow({ vibrate: false, resumed: 'suspended' }).window,
    { navigator: { vibrate() { throw new Error('nie'); } }, AudioContext: class { constructor() { throw new Error('nie'); } } },
  ]) {
    const signal = new TurnSignal(window);
    signal.unlock();
    signal.play();
  }
});
