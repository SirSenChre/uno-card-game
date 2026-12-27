import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { test } from 'node:test';
import { WakeLock } from '../public/wake-lock.js';

/** Udawana przeglądarka; active to liczba trzymanych blokad. */
function setup({ supported = true, refuse = false } = {}) {
  const browser = { active: 0, requests: 0 };
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const locks = new Set();
  const wakeLock = {
    async request() {
      browser.requests += 1;
      await tick();
      if (refuse) throw new Error('NotAllowedError');
      const lock = new EventTarget();
      lock.release = async () => {
        if (!locks.delete(lock)) return;
        browser.active = locks.size;
        lock.dispatchEvent(new Event('release'));
      };
      locks.add(lock);
      browser.active = locks.size;
      return lock;
    },
  };
  const setVisible = async (visible) => {
    document.visibilityState = visible ? 'visible' : 'hidden';
    if (!visible) await Promise.all([...locks].map((lock) => lock.release()));
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
  };
  return { browser, setVisible, lock: new WakeLock(supported ? { wakeLock } : {}, document) };
}

async function settle() {
  for (let i = 0; i < 5; i += 1) await tick();
}

test('blokada działa tylko w trakcie partii', async () => {
  const { browser, lock } = setup();
  lock.update(false);
  await settle();
  assert.equal(browser.requests, 0);
  lock.update(true);
  lock.update(true);
  await settle();
  assert.deepEqual(browser, { active: 1, requests: 1 });
  lock.update(false);
  await settle();
  assert.equal(browser.active, 0);
});

test('po powrocie na stronę blokada jest brana ponownie', async () => {
  const { browser, lock, setVisible } = setup();
  lock.update(true);
  await settle();
  await setVisible(false);
  assert.equal(browser.active, 0);
  await setVisible(true);
  assert.deepEqual(browser, { active: 1, requests: 2 });
  await setVisible(false);
  lock.update(false);
  await setVisible(true);
  assert.deepEqual(browser, { active: 0, requests: 2 });
});

test('zgoda, która przyszła po końcu partii, jest od razu zwalniana', async () => {
  const { browser, lock } = setup();
  lock.update(true);
  lock.update(false);
  await settle();
  assert.deepEqual(browser, { active: 0, requests: 1 });
});

test('brak wsparcia i odmowa nie powodują błędu', async () => {
  for (const options of [{ supported: false }, { refuse: true }]) {
    const { browser, lock, setVisible } = setup(options);
    lock.update(true);
    await settle();
    await setVisible(false);
    await setVisible(true);
    lock.update(false);
    await settle();
    assert.equal(browser.active, 0);
  }
});
