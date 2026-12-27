import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cardCount, describeEvent, describeResult, secondsLeft,
} from '../public/messages.js';

const state = {
  playerId: 'a',
  players: [{ id: 'a', nick: 'Ala' }, { id: 'b', nick: 'Olek' }],
  game: { players: [{ id: 'a', nick: 'Ala' }, { id: 'b', nick: 'Olek' }, { id: 'c', nick: 'Ewa' }] },
};

test('odmiana słowa karta', () => {
  const expected = {
    0: '0 kart', 1: '1 karta', 2: '2 karty', 4: '4 karty', 5: '5 kart', 11: '11 kart',
    12: '12 kart', 14: '14 kart', 21: '21 kart', 22: '22 karty', 101: '101 kart',
  };
  for (const [count, text] of Object.entries(expected)) assert.equal(cardCount(Number(count)), text);
});

test('opisy zdarzeń', () => {
  const describe = (event) => describeEvent(event, state);
  const red5 = { id: 1, color: 'red', value: '5' };
  assert.equal(describe({ type: 'card_played', playerId: 'a', card: red5 }), 'Ty: Czerwony 5');
  assert.equal(describe({ type: 'cards_drawn', playerId: 'b', count: 2 }), 'Olek: +2 karty');
  assert.equal(describe({ type: 'cards_drawn', playerId: 'a', count: 1, cards: [red5] }), 'Ty: dobrane: Czerwony 5');
  assert.equal(describe({ type: 'cards_drawn', playerId: 'a', count: 0, cards: [] }), 'Ty: nie ma czego dobrać');
  assert.equal(describe({ type: 'uno_caught', playerId: 'b', catcherId: 'a' }), 'Olek: brak UNO, kara! (Ty – złapanie)');
  assert.equal(describe({ type: 'player_left', playerId: 'x', nick: 'Jan' }), 'Jan: wyjście z pokoju');
  assert.equal(describe({ type: 'player_kicked', playerId: 'x', nick: 'Jan' }), 'Jan: usunięcie przez hosta');
  assert.equal(describe({ type: 'player_skipped', playerId: 'x', nick: 'Jan' }), 'Jan: nowa partia bez tej osoby');
  assert.equal(describe({ type: 'turn_changed', playerId: 'b' }), null);
});

test('koniec czasu i brak połączenia mają różne opisy', () => {
  const describe = (reason) => describeEvent({ type: 'turn_timed_out', playerId: 'b', reason }, state);
  assert.equal(describe('idle'), 'Olek: koniec czasu, serwer kończy turę');
  assert.equal(describe('disconnected'), 'Olek: brak połączenia, serwer kończy turę');
});

test('pozostałe sekundy są zaokrąglane w górę i nie spadają poniżej zera', () => {
  assert.deepEqual([60_000, 59_001, 1, 0, -500].map(secondsLeft), [60, 60, 1, 0, 0]);
});

test('opis wyniku, także gdy zwycięzca wyszedł z pokoju', () => {
  const result = (winnerIds, endReason = 'empty_hand') =>
    describeResult({ ...state, game: { ...state.game, winnerIds, endReason } });
  assert.equal(result(['a']).title, 'Wygrywasz!');
  assert.equal(result(['c']).title, 'Wygrywa Ewa');
  assert.equal(result(['a', 'b'], 'blocked').title, 'Remis: Ala, Olek');
  assert.notEqual(result(['a'], 'players_left').reason, '');
});
