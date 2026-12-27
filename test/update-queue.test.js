import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { test } from 'node:test';
import { UpdateQueue } from '../public/update-queue.js';

/** Kolejka z ręcznie kończonymi animacjami i zapisem tego, co pokazano. */
function setup({ canAnimate = () => true } = {}) {
  const shown = [];
  let finish = () => {};
  const queue = new UpdateQueue({
    canAnimate,
    animate(update) {
      shown.push(`animacja ${update}`);
      return new Promise((resolve) => { finish = resolve; });
    },
    show: (updates) => shown.push(`od razu ${updates.join()}`),
    stop: () => finish(),
  });
  return { queue, shown, finish: async () => { finish(); await tick(); } };
}

test('aktualizacje są animowane po kolei', async () => {
  const { queue, shown, finish } = setup();
  queue.push(1);
  queue.push(2);
  assert.deepEqual(shown, ['animacja 1']);
  assert.equal(queue.isBehind, true);
  await finish();
  assert.deepEqual(shown, ['animacja 1', 'animacja 2']);
  assert.equal(queue.isBehind, false);
});

test('przy zaległościach pokazuje od razu wszystko, bez gubienia aktualizacji', async () => {
  const { queue, shown, finish } = setup();
  [1, 2, 3, 4].forEach((update) => queue.push(update));
  assert.deepEqual(shown, ['animacja 1', 'od razu 2,3,4']);
  assert.equal(queue.isBehind, false);
  await finish();
  queue.push(5);
  assert.equal(shown.at(-1), 'animacja 5');
});

test('bez zgody na animacje pokazuje stan od razu', () => {
  const { queue, shown } = setup({ canAnimate: () => false });
  queue.push(1);
  queue.push(2);
  assert.deepEqual(shown, ['od razu 1', 'od razu 2']);
});

test('clear porzuca oczekujące aktualizacje', async () => {
  const { queue, shown, finish } = setup();
  queue.push(1);
  queue.push(2);
  queue.clear();
  await finish();
  assert.deepEqual(shown, ['animacja 1']);
});

test('błąd animacji nie zatrzymuje kolejki', async (t) => {
  t.mock.method(console, 'error', () => {});
  const seen = [];
  const queue = new UpdateQueue({
    canAnimate: () => true,
    async animate(update) {
      seen.push(update);
      throw new Error('test');
    },
    show() {},
    stop() {},
  });
  queue.push(1);
  queue.push(2);
  await tick();
  assert.deepEqual(seen, [1, 2]);
});
