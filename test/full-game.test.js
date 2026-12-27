// Test całości: czterech klientów gra samodzielnie, każdy na podstawie
// tego, co sam dostał od serwera.

import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { COLORS } from '../public/cards.js';
import { startServer } from './client.js';

const NICKS = ['Ala', 'Olek', 'Ewa', 'Jan'];
const GAME_LIMIT_MS = 25_000;
const TURN_TIMEOUT_MS = 60;

const pick = (items) => items[Math.floor(Math.random() * items.length)];

/** Karty w danych poza miejscami, w których wolno im być. */
function unexpectedCards({ state, events }, playerId) {
  const find = (data) => {
    if (data === null || typeof data !== 'object') return [];
    if ('value' in data && 'color' in data) return [data];
    return Object.values(data).flatMap(find);
  };
  const { hand, topCard, ...game } = state.game ?? {};
  const restOfEvents = events.map(({ card, cards, ...event }) =>
    (cards && event.playerId !== playerId ? { ...event, cards } : event));
  return find([{ ...state, game }, restOfEvents]);
}

class Player {
  problems = [];
  timedOut = 0;
  finishedGames = 0;
  #server;
  #counts = null;
  #acting = false;

  constructor(server, nick) {
    this.#server = server;
    this.nick = nick;
  }

  get state() {
    return this.client.state;
  }

  async enter(name, payload) {
    this.client = await this.#server.connect();
    this.#counts = null;
    this.client.socket.on('update', (update) => {
      try {
        this.#check(update);
      } catch (error) {
        this.problems.push(error);
      }
      this.#act();
    });
    const seat = await this.client.ok(name, payload);
    this.seat ??= seat;
    assert.equal(seat.playerId, this.seat.playerId);
  }

  drop() {
    this.client.disconnect();
  }

  comeBack() {
    return this.enter('room:resume', { code: this.seat.code, token: this.seat.token });
  }

  /** Każda aktualizacja musi być spójna, a zdarzenia muszą wyjaśniać zmianę stanu. */
  #check(update) {
    const { state, events } = update;
    assert.deepEqual(unexpectedCards(update, this.seat?.playerId ?? state.playerId), []);
    this.timedOut += events.filter(({ type }) => type === 'turn_timed_out').length;
    this.finishedGames += events.filter(({ type }) => type === 'game_over').length;
    if (!state.game) return;

    const actual = Object.fromEntries(state.game.players.map(({ id, cardCount }) => [id, cardCount]));
    assert.equal(actual[state.playerId], state.game.hand.length);
    for (const event of events) {
      if (event.type === 'game_started') {
        this.#counts = Object.fromEntries(event.playerIds.map((id) => [id, event.handSize]));
      }
      if (this.#counts && event.type === 'card_played') this.#counts[event.playerId] -= 1;
      if (this.#counts && event.type === 'cards_drawn') this.#counts[event.playerId] += event.count;
    }
    if (this.#counts) assert.deepEqual(this.#counts, actual);
    this.#counts = actual;
  }

  async #act() {
    if (this.#acting) return;
    this.#acting = true;
    const { client } = this;
    try {
      while (client.socket.connected && this.#hasSomethingToDo()) {
        await sleep(1);
        if (!client.socket.connected || !this.#hasSomethingToDo()) break;
        const response = await this.#move(client);
        // Ktoś mógł nas ubiec tylko przy zgłaszaniu i łapaniu UNO.
        const raced = ['uno_not_available', 'nothing_to_catch'].includes(response.code);
        if (!response.ok && !raced) throw new Error(`${this.nick}: ${response.code}`);
      }
    } catch (error) {
      // Zerwane połączenie w trakcie ruchu jest częścią testu.
      if (client.socket.connected) this.problems.push(error);
    }
    this.#acting = false;
    // Po powrocie ruch mógł już czekać, gdy kończyła się pętla starego połączenia.
    if (client !== this.client) this.#act();
  }

  #hasSomethingToDo() {
    const { phase, game, playerId } = this.state ?? {};
    return phase === 'playing' && (game.currentPlayerId === playerId || game.unoPendingId !== null);
  }

  #move(client) {
    const { game, playerId } = this.state;
    if (game.unoPendingId === playerId) return client.send('game:uno');
    if (game.unoPendingId !== null) return client.send('game:catch', { targetId: game.unoPendingId });
    if (game.playableCardIds.length > 0 && Math.random() < 0.9) {
      return client.send('game:play', {
        cardId: pick(game.playableCardIds), color: pick(COLORS), uno: Math.random() < 0.5,
      });
    }
    return client.send(game.canPass ? 'game:pass' : 'game:draw');
  }
}

async function openTable(t) {
  // Boty grają bez przerw, dużo szybciej niż ludzie, więc limit żądań by je zatrzymał.
  const server = await startServer(t, { turnTimeoutMs: TURN_TIMEOUT_MS, requestsPerSecond: 10_000 });
  const players = NICKS.map((nick) => new Player(server, nick));
  const [host, ...guests] = players;
  await host.enter('room:create', { nick: host.nick });
  const { code } = host.seat;
  for (const guest of guests) await guest.enter('room:join', { code, nick: guest.nick });
  return { players, host, room: server.rooms.rooms.get(code) };
}

async function waitUntil(condition, description) {
  const deadline = Date.now() + GAME_LIMIT_MS;
  while (!condition()) {
    assert.ok(Date.now() < deadline, `Nie doczekano się: ${description}`);
    await sleep(5);
  }
}

function assertNoProblems(players) {
  assert.deepEqual(players.flatMap(({ problems }) => problems), []);
}

function assertSameResult(players, room) {
  const winners = room.game.winnerIds;
  assert.ok(winners.length > 0);
  for (const { state } of players) {
    assert.equal(state.phase, 'finished');
    assert.deepEqual(state.game.winnerIds, winners);
    assert.deepEqual(state.players.map(({ nick }) => nick), NICKS);
  }
}

test('cztery osoby rozgrywają trzy partie pod rząd', async (t) => {
  const { players, host, room } = await openTable(t);
  for (let round = 1; round <= 3; round += 1) {
    await host.client.ok('game:start');
    await waitUntil(() => players.every(({ finishedGames }) => finishedGames === round), `koniec partii ${round}`);
    assertSameResult(players, room);
    assertNoProblems(players);
  }
  assert.equal(players[0].timedOut, 0);
});

test('partia z rozłączeniami: nieobecny gracz, utrata tunelu i losowe zerwania', async (t) => {
  const { players, host, room } = await openTable(t);
  const byId = (id) => players.find(({ seat }) => seat.playerId === id);
  const hasOwnHand = (player) => {
    const { hand } = room.game.players.find(({ id }) => id === player.seat.playerId);
    return isDeepStrictEqual(player.state.game.hand, hand);
  };

  // 1. Wszyscy tracą połączenie na dłużej niż limit tury: partia czeka.
  await host.client.ok('game:start');
  players.forEach((player) => player.drop());
  await waitUntil(() => room.players.every(({ connection }) => !connection), 'rozłączenie wszystkich');
  const frozen = JSON.stringify(room.game);
  await sleep(TURN_TIMEOUT_MS * 3);
  assert.equal(JSON.stringify(room.game), frozen);

  // 2. Wracają wszyscy oprócz gracza na ruchu: serwer gra za niego.
  const absent = byId(room.game.currentPlayer.id);
  const present = players.filter((player) => player !== absent);
  await Promise.all(present.map((player) => player.comeBack()));
  await waitUntil(() => present.every(({ timedOut }) => timedOut > 0), 'ruch za nieobecnego');
  await absent.comeBack();
  await waitUntil(() => hasOwnHand(absent), 'karty po powrocie');

  // 3. Do końca partii ktoś co chwilę znika i wraca, czasem po limicie tury.
  while (room.phase === 'playing') {
    const player = pick(players);
    player.drop();
    await sleep(Math.random() < 0.3 ? TURN_TIMEOUT_MS * 1.5 : 10);
    await player.comeBack();
    await sleep(15);
  }
  await waitUntil(() => players.every(({ state }) => state.phase === 'finished'), 'wyniki u wszystkich');
  assertSameResult(players, room);

  // 4. Po takiej partii da się zagrać następną. Host mógł stracić rolę przez rozłączenia.
  await byId(room.hostId).client.ok('game:start');
  await waitUntil(() => room.phase === 'finished', 'koniec drugiej partii');
  await waitUntil(() => players.every(({ state }) => state.phase === 'finished'), 'wyniki u wszystkich');
  assertSameResult(players, room);
  assertNoProblems(players);
});
