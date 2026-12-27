import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SeatAttempt } from '../public/seat-attempt.js';

const failure = (code) => Object.assign(new Error(code), { code });

/** replies: kolejne odpowiedzi serwera; kod błędu jako tekst albo miejsce jako obiekt. */
function setup(replies, { connected = true } = {}) {
  const sent = [];
  const attempt = new SeatAttempt(async (name, payload) => {
    sent.push({ name, ...payload });
    const reply = replies.shift();
    if (typeof reply === 'string') throw failure(reply);
    return reply;
  }, () => connected);
  return { attempt, sent, ids: () => sent.map(({ attemptId }) => attemptId) };
}

const JOIN = ['room:join', { code: 'ABCD', nick: 'Ala' }];

test('identyfikator ma 128 bitów, a po sukcesie powstaje nowy', async () => {
  const { attempt, ids } = setup([{ token: 1 }, { token: 2 }]);
  assert.deepEqual(await attempt.enter(...JOIN), { token: 1 });
  await attempt.enter(...JOIN);
  const [first, second] = ids();
  assert.match(first, /^[0-9a-f]{32}$/);
  assert.notEqual(first, second);
});

test('brak odpowiedzi przy trwającym połączeniu: ta sama próba idzie jeszcze raz', async () => {
  const { attempt, ids } = setup(['no_reply', { token: 1 }]);
  assert.deepEqual(await attempt.enter(...JOIN), { token: 1 });
  const [first, second] = ids();
  assert.equal(first, second);
  assert.equal(attempt.isUnanswered, false);
});

test('po zerwaniu połączenia próbę można ponowić z tym samym identyfikatorem', async () => {
  const { attempt, sent, ids } = setup(['no_reply', 'offline', { token: 1 }], { connected: false });
  await assert.rejects(attempt.enter(...JOIN), { code: 'no_reply' });
  assert.equal(attempt.isUnanswered, true);
  await assert.rejects(attempt.repeat(), { code: 'offline' });
  assert.equal(attempt.isUnanswered, true);
  await attempt.repeat();
  assert.equal(new Set(ids()).size, 1);
  assert.deepEqual(sent[0], sent[2]);
  assert.equal(attempt.isUnanswered, false);
});

test('odmowa z powodu limitu nie kasuje niewiadomej, a zmiana danych tak', async () => {
  const { attempt, ids } = setup(['no_reply', 'too_many_requests', 'too_many_requests'], { connected: false });
  await assert.rejects(attempt.enter(...JOIN), { code: 'no_reply' });
  await assert.rejects(attempt.repeat(), { code: 'too_many_requests' });
  assert.equal(attempt.isUnanswered, true);
  assert.equal(new Set(ids()).size, 1);
  await assert.rejects(attempt.enter('room:join', { code: 'ABCD', nick: 'Ola' }), { code: 'too_many_requests' });
  assert.equal(attempt.isUnanswered, false);
});

test('zmiana nicku, kodu lub rodzaju próby daje nowy identyfikator, błąd serwera nie', async () => {
  const { attempt, ids } = setup(Array(5).fill('nick_taken'));
  for (const [name, payload] of [
    JOIN, JOIN,
    ['room:join', { code: 'ABCD', nick: 'Ola' }],
    ['room:join', { code: 'WXYZ', nick: 'Ola' }],
    ['room:create', { nick: 'Ola' }],
  ]) {
    await assert.rejects(attempt.enter(name, payload), { code: 'nick_taken' });
    assert.equal(attempt.isUnanswered, false);
  }
  const [first, repeated, ...others] = ids();
  assert.equal(first, repeated);
  assert.equal(new Set([first, ...others]).size, 4);
});
