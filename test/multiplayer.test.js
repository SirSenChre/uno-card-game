import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, test } from 'node:test';
import { CODE_ALPHABET, DEFAULT_OPTIONS } from '../rooms.js';
import { createDeck } from '../game.js';
import { startServer } from './client.js';

const FAST = { turnTimeoutMs: 60, seatTimeoutMs: 60, roomTimeoutMs: 60 };

/** Pokój z podanymi graczami; pierwszy jest hostem. */
async function openRoom(server, nicks) {
  const clients = [];
  let code;
  for (const nick of nicks) {
    const client = await server.connect();
    const seat = code
      ? await client.ok('room:join', { code, nick })
      : await client.ok('room:create', { nick });
    code = seat.code;
    client.seat = seat;
    clients.push(client);
  }
  return { clients, code, room: server.rooms.rooms.get(code) };
}

async function openGame(server, nicks) {
  const opened = await openRoom(server, nicks);
  await opened.clients[0].ok('game:start');
  await Promise.all(opened.clients.map((client) => client.until(({ state }) => state.phase === 'playing')));
  return opened;
}

/** Klient, który ma teraz ruch, i pozostali. */
function byTurn({ clients, room }) {
  const { id } = room.game.currentPlayer;
  return {
    active: clients.find(({ seat }) => seat.playerId === id),
    others: clients.filter(({ seat }) => seat.playerId !== id),
  };
}

async function rejected(promise, code) {
  const response = await promise;
  assert.equal(response.ok, false);
  assert.equal(response.code, code);
  assert.equal(typeof response.message, 'string');
}

describe('pokoje', { concurrency: true }, () => {
  test('tworzenie i dołączanie, kod bez rozróżniania wielkości liter', async (t) => {
    const server = await startServer(t);
    const host = await server.connect();
    const seat = await host.ok('room:create', { nick: 'Ala' });
    assert.equal(seat.code.length, 4);
    assert.ok([...seat.code].every((char) => CODE_ALPHABET.includes(char)));

    const guest = await server.connect();
    await guest.ok('room:join', { code: ` ${seat.code.toLowerCase()} `, nick: 'Olek' });
    await host.until(({ state }) => state.players.length === 2);
    assert.deepEqual(host.state.players.map(({ nick }) => nick), ['Ala', 'Olek']);
    assert.equal(host.state.hostId, seat.playerId);
    assert.equal(host.state.phase, 'lobby');
  });

  test('nick jest czyszczony, skracany do 16 znaków i nie może się powtarzać', async (t) => {
    const server = await startServer(t);
    const host = await server.connect();
    await rejected(host.send('room:create', { nick: ' \u200b ' }), 'invalid_nick');
    await rejected(host.send('room:create', { nick: { a: 1 } }), 'invalid_nick');
    const { code } = await host.ok('room:create', { nick: '  <b>Żółć</b>\n\u202e  12345678 ' });
    assert.equal(host.state.players[0].nick, '<b>Żółć</b> 1234');

    const guest = await server.connect();
    await rejected(guest.send('room:join', { code, nick: '<B>żółć</B> 1234' }), 'nick_taken');
    await guest.ok('room:join', { code, nick: '😀'.repeat(20) });
    assert.equal([...guest.state.players[1].nick].length, 16);

    const other = await server.connect();
    await other.ok('room:join', { code, nick: 'Żółw' });
    const copy = await server.connect();
    await rejected(copy.send('room:join', { code, nick: 'żółw'.normalize('NFD') }), 'nick_taken');
  });

  test('zły kod, pełny pokój i dołączanie w trakcie gry', async (t) => {
    const server = await startServer(t);
    const { clients, code } = await openRoom(server, Array.from({ length: 10 }, (_, i) => `g${i}`));
    const late = await server.connect();
    await rejected(late.send('room:join', { code: '0000', nick: 'X' }), 'room_not_found');
    await rejected(late.send('room:join', { nick: 'X' }), 'room_not_found');
    await rejected(late.send('room:join', { code, nick: 'X' }), 'room_full');
    await rejected(clients[0].send('room:create', { nick: 'X' }), 'already_in_room');
    await clients[9].ok('room:leave');
    await clients[0].ok('game:start');
    await rejected(late.send('room:join', { code, nick: 'X' }), 'game_in_progress');
  });

  test('grę startuje tylko host i potrzeba 2 graczy', async (t) => {
    const server = await startServer(t);
    const { clients: [host], code } = await openRoom(server, ['Ala']);
    await rejected(host.send('game:start'), 'invalid_player_count');
    await rejected(host.send('game:draw'), 'game_not_started');
    const guest = await server.connect();
    await rejected(guest.send('game:start'), 'not_in_room');
    await guest.ok('room:join', { code, nick: 'Olek' });
    await rejected(guest.send('game:start'), 'host_only');
    await host.ok('game:start');
    await rejected(host.send('game:start'), 'game_in_progress');
  });

  test('gdy wychodzi host, rolę przejmuje obecny gracz; pusty pokój znika', async (t) => {
    const server = await startServer(t);
    const { clients: [host, away, guest], code } = await openRoom(server, ['Ala', 'Olek', 'Ewa']);
    away.disconnect();
    await guest.untilEvent('player_disconnected');
    await host.ok('room:leave');
    await guest.untilEvent('host_changed');
    assert.equal(guest.state.hostId, guest.seat.playerId);
    assert.equal(guest.state.players.length, 2);

    const { clients: [alone], code: otherCode } = await openRoom(server, ['Jan']);
    await alone.ok('room:leave');
    assert.equal(server.rooms.rooms.has(otherCode), false);
    assert.equal(server.rooms.rooms.has(code), true);
  });

  test('błędne dane nie psują serwera', async (t) => {
    const server = await startServer(t);
    const opened = await openGame(server, ['Ala', 'Olek']);
    const { active } = byTurn(opened);
    for (const payload of [null, 5, 'x', [], { cardId: {} }, { cardId: '1' }]) {
      await rejected(active.send('game:play', payload), 'card_not_in_hand');
    }
    for (const payload of [null, {}, { targetId: null }]) {
      await rejected(active.send('game:catch', payload), 'nothing_to_catch');
    }
    active.socket.emit('game:draw');
    await active.untilEvent('cards_drawn');
  });
});

describe('tury', { concurrency: true }, () => {
  test('tylko gracz na ruchu może grać, a wszyscy dostają zdarzenia', async (t) => {
    const server = await startServer(t);
    const opened = await openGame(server, ['Ala', 'Olek', 'Ewa']);
    const { active, others } = byTurn(opened);
    await rejected(others[0].send('game:draw'), 'not_your_turn');

    await active.ok('game:draw');
    await Promise.all(opened.clients.map((client) => client.untilEvent('cards_drawn')));
    const drawn = (client) => client.events.find(({ type }) => type === 'cards_drawn');
    assert.equal(drawn(active).cards.length, 1);
    assert.equal('cards' in drawn(others[0]), false);
    assert.equal(drawn(others[0]).playerId, active.seat.playerId);
  });

  test('zgłaszanie i łapanie UNO', async (t) => {
    const server = await startServer(t);
    const opened = await openGame(server, ['Ala', 'Olek', 'Ewa']);
    const { active, others } = byTurn(opened);
    const deck = createDeck();
    const { game } = opened.room;
    game.discardPile = [deck[0]];
    game.currentColor = deck[0].color;
    game.currentPlayer.hand = [deck[1], deck[2]];

    await active.ok('game:play', { cardId: deck[1].id });
    await others[1].until(({ state }) => state.game.unoPendingId === active.seat.playerId);
    await others[1].ok('game:catch', { targetId: active.seat.playerId });
    await active.untilEvent('uno_caught');
    assert.equal(active.state.game.hand.length, 3);
    await rejected(active.send('game:uno'), 'uno_not_available');
  });

  test('koniec partii i „Jeszcze raz” z tymi samymi graczami', async (t) => {
    const server = await startServer(t);
    const opened = await openGame(server, ['Ala', 'Olek']);
    const { active, others: [other] } = byTurn(opened);
    const { game } = opened.room;
    const last = createDeck().find(({ color, value }) => color === game.currentColor && value === '1');
    game.currentPlayer.hand = [last];
    await active.ok('game:play', { cardId: last.id });
    await other.untilEvent('game_over');
    assert.equal(other.state.phase, 'finished');
    assert.deepEqual(other.state.game.winnerIds, [active.seat.playerId]);

    const [host, guest] = opened.clients;
    await rejected(guest.send('game:start'), 'host_only');
    await host.ok('game:start');
    await guest.until(({ state }) => state.phase === 'playing');
    assert.deepEqual(
      guest.state.game.players.map(({ id, cardCount }) => [id, cardCount]),
      opened.clients.map(({ seat }) => [seat.playerId, 7]),
    );
  });

  test('po partii wyniki zostają, gdy ktoś wyjdzie, a nowa osoba otwiera poczekalnię', async (t) => {
    const server = await startServer(t);
    const { clients: [host, guest], code } = await openGame(server, ['Ala', 'Olek']);
    await guest.ok('room:leave');
    await host.untilEvent('game_over');
    assert.equal(host.state.game.endReason, 'players_left');
    assert.deepEqual(host.state.game.winnerIds, [host.seat.playerId]);
    assert.equal(host.state.game.players[0].nick, 'Ala');
    await guest.ok('room:join', { code, nick: 'Olek' });
    await host.until(({ state }) => state.phase === 'lobby');
    assert.equal(host.state.game, null);
  });

  test('wyjście w trakcie gry usuwa gracza, reszta gra dalej', async (t) => {
    const server = await startServer(t);
    const opened = await openGame(server, ['Ala', 'Olek', 'Ewa']);
    const { active, others } = byTurn(opened);
    await active.ok('room:leave');
    await others[0].untilEvent('player_left');
    assert.equal(others[0].state.game.players.length, 2);
    await byTurn(opened).active.ok('game:draw');
  });
});

describe('usuwanie gracza', { concurrency: true }, () => {
  test('tylko host może usuwać, i to nie siebie', async (t) => {
    const server = await startServer(t);
    const { clients: [host, guest, other] } = await openRoom(server, ['Ala', 'Olek', 'Ewa']);
    await rejected(guest.send('room:kick', { targetId: other.seat.playerId }), 'host_only');
    await rejected(host.send('room:kick', { targetId: host.seat.playerId }), 'cannot_kick_self');
    for (const payload of [null, {}, { targetId: null }, { targetId: 'x' }, { targetId: {} }]) {
      await rejected(host.send('room:kick', payload), 'player_not_found');
    }
    assert.equal(host.state.players.length, 3);
  });

  test('w poczekalni: usunięty traci sesję i token, ale może dołączyć od nowa', async (t) => {
    const server = await startServer(t);
    const { clients: [host, guest], code } = await openRoom(server, ['Ala', 'Olek']);
    await host.ok('room:kick', { targetId: guest.seat.playerId });
    await guest.until(({ kicked }) => kicked);
    assert.deepEqual(host.state.players.map(({ nick }) => nick), ['Ala']);
    assert.equal(host.events.at(-1).type, 'player_kicked');

    const seen = guest.updates.length;
    await rejected(guest.send('room:leave'), 'not_in_room');
    await rejected(guest.send('room:resume', { code, token: guest.seat.token }), 'seat_not_found');
    assert.equal(guest.updates.length, seen);
    const seat = await guest.ok('room:join', { code, nick: 'Olek' });
    assert.notEqual(seat.playerId, guest.seat.playerId);
  });

  test('w trakcie partii działa jak wyjście gracza, także gdy to jego tura', async (t) => {
    const server = await startServer(t);
    const opened = await openGame(server, ['Ala', 'Olek', 'Ewa']);
    const { clients: [host, guest, other], code, room } = opened;
    room.game.turnIndex = 1;
    await host.ok('room:kick', { targetId: guest.seat.playerId });
    await guest.until(({ kicked }) => kicked);
    assert.deepEqual(host.updates.at(-1).events.map(({ type }) => type),
      ['player_kicked', 'cards_returned', 'turn_changed']);
    assert.equal(room.game.players.length, 2);
    await rejected(guest.send('game:draw'), 'not_in_room');
    await rejected(guest.send('room:resume', { code, token: guest.seat.token }), 'seat_not_found');
    await other.until(({ state }) => state.game.currentPlayerId === other.seat.playerId);
    await other.ok('game:draw');
  });

  test('rozłączonego też można usunąć, a po partii zostają wyniki', async (t) => {
    const server = await startServer(t);
    const { clients: [host, guest], code } = await openGame(server, ['Ala', 'Olek']);
    guest.disconnect();
    await host.untilEvent('player_disconnected');
    await host.ok('room:kick', { targetId: guest.seat.playerId });
    assert.equal(host.state.phase, 'finished');
    assert.deepEqual(host.state.game.winnerIds, [host.seat.playerId]);

    const third = await server.connect();
    await third.ok('room:join', { code, nick: 'Ewa' });
    await host.ok('game:start');
    const { game } = server.rooms.rooms.get(code);
    game.removePlayer(third.state.playerId);
    await host.ok('room:kick', { targetId: third.state.playerId });
    assert.equal(host.state.phase, 'finished');
    assert.equal(host.state.players.length, 1);
    const back = await server.connect();
    await rejected(back.send('room:resume', { code, token: guest.seat.token }), 'seat_not_found');
  });
});

describe('nowa partia bez nieobecnych', { concurrency: true }, () => {
  async function openWithAbsent(server) {
    const opened = await openRoom(server, ['Ala', 'Olek', 'Ewa']);
    const [host, , absent] = opened.clients;
    absent.disconnect();
    await host.untilEvent('player_disconnected');
    return { ...opened, host, guest: opened.clients[1], absent };
  }
  const nicks = (players) => players.map(({ nick }) => nick);

  test('pominięci tracą miejsce, a reszta gra', async (t) => {
    const server = await startServer(t, { seatTimeoutMs: 300 });
    const { host, guest, absent, code, room } = await openWithAbsent(server);
    await host.ok('game:start', { skipIds: [absent.seat.playerId] });
    await guest.until(({ state }) => state.phase === 'playing');
    assert.deepEqual(nicks(guest.state.players), ['Ala', 'Olek']);
    assert.deepEqual(nicks(guest.state.game.players), ['Ala', 'Olek']);
    assert.deepEqual(guest.updates.at(-1).events.slice(0, 2).map(({ type }) => type),
      ['player_skipped', 'game_started']);

    const back = await server.connect();
    await rejected(back.send('room:resume', { code, token: absent.seat.token }), 'seat_not_found');
    // Po partii pokój działa dalej, bo nie zostało w nim żadne miejsce spoza gry.
    await guest.ok('room:leave');
    await host.until(({ state }) => state.phase === 'finished');
    await sleep(350);
    assert.deepEqual(room.players.map(({ nick }) => nick), ['Ala']);
  });

  test('działa też przy „Jeszcze raz”', async (t) => {
    const server = await startServer(t);
    const { clients: [host, guest, third], room } = await openGame(server, ['Ala', 'Olek', 'Ewa']);
    guest.disconnect();
    await host.untilEvent('player_disconnected');
    room.game.currentPlayer.hand = [createDeck().find(({ value }) => value === 'wild')];
    room.play(room.players[0], (game) => game.playCard(game.currentPlayer.id, game.currentPlayer.hand[0].id, { color: 'red' }));
    await host.ok('game:start', { skipIds: [guest.seat.playerId] });
    await third.until(({ state }) => state.phase === 'playing');
    assert.deepEqual(nicks(third.state.game.players), ['Ala', 'Ewa']);
  });

  test('gdy zostałaby 1 osoba, serwer odmawia i niczego nie zmienia', async (t) => {
    const server = await startServer(t);
    const { host, guest, absent, code } = await openWithAbsent(server);
    guest.disconnect();
    await host.until(({ state }) => state.players.filter(({ connected }) => !connected).length === 2);
    const before = host.updates.length;
    const skipIds = [guest.seat.playerId, absent.seat.playerId];
    await rejected(host.send('game:start', { skipIds }), 'not_enough_players');
    assert.equal(host.updates.length, before);
    assert.equal(host.state.phase, 'lobby');
    const back = await server.connect();
    await back.ok('room:resume', { code, token: guest.seat.token });
  });

  test('nie pomija obecnych ani nieobecnych, o których host nie został zapytany', async (t) => {
    const server = await startServer(t);
    const { host, guest, room } = await openWithAbsent(server);
    await rejected(guest.send('game:start', { skipIds: [] }), 'host_only');
    await host.ok('game:start', { skipIds: [guest.seat.playerId, host.seat.playerId, 'x', null] });
    assert.deepEqual(room.game.players.length, 3);
  });

  test('błędna lista skipIds oznacza grę ze wszystkimi', async (t) => {
    const server = await startServer(t);
    const { host, room } = await openWithAbsent(server);
    await host.ok('game:start', { skipIds: 'x' });
    assert.equal(room.game.players.length, 3);
  });
});

describe('zgubiona odpowiedź przy wejściu', { concurrency: true }, () => {
  const newId = () => randomBytes(16).toString('hex');
  /** Wysyła żądanie i zrywa połączenie, nie czekając na odpowiedź. */
  async function sendAndDrop(server, name, payload, done) {
    const client = await server.connect();
    client.socket.emit(name, payload);
    await client.until(({ state }) => state !== undefined);
    client.disconnect();
    await done();
  }

  test('room:join po zerwaniu oddaje to samo miejsce, także w pełnym pokoju i w trakcie gry', async (t) => {
    const server = await startServer(t);
    const { clients: [host, ...rest], code, room } = await openRoom(server, Array.from({ length: 9 }, (_, i) => `g${i}`));
    const payload = { code, nick: 'Olek', attemptId: newId() };
    await sendAndDrop(server, 'room:join', payload, () => host.untilEvent('player_disconnected'));
    const { id, token } = room.players[9];

    const second = await server.connect();
    const seat = await second.ok('room:join', { ...payload, code: code.toLowerCase() });
    assert.deepEqual(seat, { ok: true, code, playerId: id, token });
    assert.equal(room.players.length, 10);

    await host.ok('game:start');
    const third = await server.connect();
    assert.equal((await third.ok('room:join', payload)).token, token);
    assert.equal(third.state.game.hand.length, 7);
    await second.until(({ replaced }) => replaced);

    for (const { updates } of [host, ...rest]) {
      assert.equal(JSON.stringify(updates).includes(payload.attemptId), false);
      assert.equal(JSON.stringify(updates).includes(token), false);
    }
  });

  test('room:create po zerwaniu oddaje ten sam pokój', async (t) => {
    const server = await startServer(t);
    const { rooms } = server.rooms;
    const payload = { nick: 'Ala', attemptId: newId() };
    await sendAndDrop(server, 'room:create', payload, async () => {
      while ([...rooms.values()][0].players[0].connection) await sleep(5);
    });
    const [room] = rooms.values();
    const back = await server.connect();
    const seat = await back.ok('room:create', payload);
    assert.equal(seat.code, room.code);
    assert.equal(seat.token, room.players[0].token);
    assert.equal(rooms.size, 1);
    assert.equal(room.players.length, 1);
  });

  test('powtórka na tym samym połączeniu oddaje miejsce, a inna próba nie', async (t) => {
    const server = await startServer(t);
    const host = await server.connect();
    const create = { nick: 'Ala', attemptId: newId() };
    const room = await host.ok('room:create', create);
    assert.deepEqual(await host.ok('room:create', create), room);
    assert.equal(server.rooms.rooms.size, 1);

    const guest = await server.connect();
    const join = { code: room.code, nick: 'Olek', attemptId: newId() };
    const seat = await guest.ok('room:join', join);
    assert.deepEqual(await guest.ok('room:join', join), seat);
    assert.equal(guest.replaced, false);
    assert.equal(guest.state.players.length, 2);
    await rejected(guest.send('room:join', { ...join, attemptId: newId() }), 'already_in_room');
    await rejected(host.send('room:join', join), 'already_in_room');
  });

  test('inna osoba z tym samym nickiem nadal dostaje nick_taken', async (t) => {
    const server = await startServer(t);
    const { clients: [host], code } = await openRoom(server, ['Ala']);
    const payload = { code, nick: 'Olek', attemptId: newId() };
    await sendAndDrop(server, 'room:join', payload, () => host.untilEvent('player_disconnected'));
    const stranger = await server.connect();
    await rejected(stranger.send('room:join', { ...payload, attemptId: newId() }), 'nick_taken');
    await rejected(stranger.send('room:join', { code, nick: 'Olek' }), 'nick_taken');
  });

  test('zły format i identyfikator z innego pokoju są odrzucane', async (t) => {
    const server = await startServer(t);
    const { code } = await openRoom(server, ['Ala']);
    const { code: otherCode } = await openRoom(server, ['Ewa']);
    const client = await server.connect();
    for (const attemptId of ['', 'abc', 'G'.repeat(32), 'a'.repeat(33), 5, null, {}, ['a'.repeat(32)]]) {
      await rejected(client.send('room:join', { code, nick: 'Olek', attemptId }), 'invalid_attempt');
      await rejected(client.send('room:create', { nick: 'Olek', attemptId }), 'invalid_attempt');
    }
    const attemptId = newId();
    await client.ok('room:join', { code, nick: 'Olek', attemptId });
    const other = await server.connect();
    await rejected(other.send('room:join', { code: otherCode, nick: 'Olek', attemptId }), 'invalid_attempt');
    await rejected(other.send('room:create', { nick: 'Olek', attemptId }), 'invalid_attempt');
  });

  test('identyfikator znika razem z miejscem i z pokojem', async (t) => {
    const server = await startServer(t);
    const { clients: [host], code } = await openRoom(server, ['Ala']);
    const guest = await server.connect();
    const join = { code, nick: 'Olek', attemptId: newId() };
    const tokens = [(await guest.ok('room:join', join)).token];
    await guest.ok('room:leave');
    tokens.push((await guest.ok('room:join', join)).token);
    await host.ok('room:kick', { targetId: guest.state.playerId });
    const last = await guest.ok('room:join', join);
    tokens.push(last.token);
    assert.equal(new Set(tokens).size, 3);

    guest.disconnect();
    await host.until(({ state }) => state.players.some(({ connected }) => !connected));
    const third = await server.connect();
    await third.ok('room:join', { code, nick: 'Ewa' });
    await host.ok('game:start', { skipIds: [last.playerId] });
    const back = await server.connect();
    await rejected(back.send('room:join', join), 'game_in_progress');

    const create = { nick: 'Jan', attemptId: newId() };
    const first = await back.ok('room:create', create);
    await back.ok('room:leave');
    assert.notEqual((await back.ok('room:create', create)).token, first.token);
  });
});

describe('limit czasu tury', { concurrency: true }, () => {
  const timeouts = (client) => client.events.filter(({ type }) => type === 'turn_timed_out');

  test('domyślne limity', () => {
    assert.equal(DEFAULT_OPTIONS.turnLimitMs, 60_000);
    assert.equal(DEFAULT_OPTIONS.turnTimeoutMs, 30_000);
    assert.equal(DEFAULT_OPTIONS.shortTurnTimeoutMs, 5_000);
    assert.equal(DEFAULT_OPTIONS.missedTurnsForShortTimeout, 2);
  });

  test('bezczynny obecny gracz traci turę po limicie', async (t) => {
    const server = await startServer(t, { turnLimitMs: 150 });
    const opened = await openGame(server, ['Ala', 'Olek']);
    const { active, others: [observer] } = byTurn(opened);
    const { turnRemainingMs } = observer.state;
    assert.ok(turnRemainingMs > 0 && turnRemainingMs <= 150);
    await observer.untilEvent('turn_timed_out');
    assert.deepEqual(timeouts(observer)[0],
      { type: 'turn_timed_out', playerId: active.seat.playerId, reason: 'idle' });
    assert.equal(observer.state.players.every(({ connected }) => connected), true);
  });

  test('dobranie karty nie zeruje limitu, a serwer nie dobiera drugi raz', async (t) => {
    const server = await startServer(t, { turnLimitMs: 400 });
    const opened = await openGame(server, ['Ala', 'Olek']);
    const { active, others: [observer] } = byTurn(opened);
    // Joker na wierzchu talii: po dobraniu tura trwa dalej.
    const { drawPile } = opened.room.game;
    drawPile.push(...drawPile.splice(drawPile.findIndex(({ color }) => color === null), 1));
    await sleep(200);
    await active.ok('game:draw');
    assert.ok(active.state.turnRemainingMs <= 210, String(active.state.turnRemainingMs));

    await observer.untilEvent('turn_timed_out');
    const update = observer.updates.find(({ events }) => events[0]?.type === 'turn_timed_out');
    assert.deepEqual(update.events.map(({ type }) => type), ['turn_timed_out', 'player_passed', 'turn_changed']);
  });

  test('wielokrotne rozłączenia i powroty nie wydłużają tury', async (t) => {
    const server = await startServer(t, { turnLimitMs: 600, turnTimeoutMs: 300 });
    const opened = await openGame(server, ['Ala', 'Olek']);
    const { active, others: [observer] } = byTurn(opened);
    const startedAt = performance.now();
    const remaining = [];
    let client = active;
    while (timeouts(observer).length === 0) {
      assert.ok(performance.now() - startedAt < 1500, 'tura trwa za długo');
      client.disconnect();
      await sleep(40);
      client = await server.connect();
      await client.ok('room:resume', { code: opened.code, token: active.seat.token });
      if (timeouts(observer).length === 0) remaining.push(client.state.turnRemainingMs);
      await sleep(40);
    }
    // Każde rozłączenie było krótsze niż 300 ms, więc zadziałał dopiero twardy limit.
    assert.ok(performance.now() - startedAt >= 550);
    assert.ok(remaining.length > 2);
    assert.deepEqual(remaining, [...remaining].sort((a, b) => b - a));
  });

  test('rozłączenie pod koniec tury nie daje czasu ponad twardy limit', async (t) => {
    const server = await startServer(t, { turnLimitMs: 400, turnTimeoutMs: 300 });
    const opened = await openGame(server, ['Ala', 'Olek']);
    const { active, others: [observer] } = byTurn(opened);
    await sleep(250);
    active.disconnect();
    await observer.untilEvent('player_disconnected');
    assert.ok(observer.state.turnRemainingMs <= 160, String(observer.state.turnRemainingMs));
    await observer.untilEvent('turn_timed_out');
    assert.equal(timeouts(observer)[0].reason, 'disconnected');
  });

  test('po dwóch pominiętych turach limit jest krótszy, a powrót go przywraca', async (t) => {
    const server = await startServer(t, { turnTimeoutMs: 200, shortTurnTimeoutMs: 50 });
    const opened = await openGame(server, ['Ala', 'Olek']);
    const { active: absent, others: [present] } = byTurn(opened);
    const id = absent.seat.playerId;
    const absentTurnMs = async () => {
      if (present.state.game.currentPlayerId !== id) {
        // Obecny gracz tylko oddaje turę.
        await present.ok('game:draw');
        if (present.state.game.canPass) await present.ok('game:pass');
      }
      return present.state.turnRemainingMs;
    };
    const skipped = (count) => present.until(() => timeouts(present).length === count, `pominięcie ${count}`);

    absent.disconnect();
    await present.untilEvent('player_disconnected');
    assert.ok(await absentTurnMs() > 50);
    await skipped(1);
    assert.ok(await absentTurnMs() > 50);
    await skipped(2);
    assert.ok(await absentTurnMs() <= 50);
    await skipped(3);

    const back = await server.connect();
    await back.ok('room:resume', { code: opened.code, token: absent.seat.token });
    back.disconnect();
    await present.until(({ state }) => !state.players.find((player) => player.id === id).connected);
    assert.ok(await absentTurnMs() > 50);
  });

  test('zegar stoi, gdy nie ma nikogo, i rusza z pozostałym czasem', async (t) => {
    const server = await startServer(t, { turnLimitMs: 500 });
    const opened = await openGame(server, ['Ala', 'Olek']);
    const { active } = byTurn(opened);
    const { hand } = opened.room.game.currentPlayer;
    await sleep(150);
    opened.clients.forEach((client) => client.disconnect());
    await sleep(600);
    assert.equal(opened.room.game.currentPlayer.id, active.seat.playerId);
    assert.equal(opened.room.game.currentPlayer.hand, hand);

    const back = await server.connect();
    await back.ok('room:resume', { code: opened.code, token: active.seat.token });
    const { turnRemainingMs } = back.state;
    assert.ok(turnRemainingMs > 100 && turnRemainingMs <= 360, String(turnRemainingMs));
    await back.untilEvent('turn_timed_out');
  });
});

describe('bezczynny host', { concurrency: true }, () => {
  const hostChanges = (client) => client.events.filter(({ type }) => type === 'host_changed');
  /** Zaczyna turę wybranego gracza i czeka, aż zobaczą ją wszyscy klienci. */
  async function setTurn({ room, clients }, index) {
    room.play(room.players[index], (game) => {
      game.turnIndex = index;
      return [{ type: 'turn_changed', playerId: game.currentPlayer.id }];
    });
    const { id } = room.players[index];
    await Promise.all(clients.filter(({ socket }) => socket.connected)
      .map((client) => client.until(({ state }) => state.game.currentPlayerId === id)));
  }
  /** Ruch klienta, który kończy jego turę. */
  async function endTurn(client) {
    await client.until(({ state, seat }) => state.game.currentPlayerId === seat.playerId);
    await client.ok('game:draw');
    if (client.state.game.canPass) await client.ok('game:pass');
  }
  /** Kończy partię: gracz na ruchu zagrywa ostatnią kartę. */
  async function finishGame(opened) {
    const { active } = byTurn(opened);
    const card = createDeck().find(({ value }) => value === 'wild');
    opened.room.game.currentPlayer.hand = [card];
    await active.ok('game:play', { cardId: card.id, color: 'red' });
    await Promise.all(opened.clients.filter(({ socket }) => socket.connected)
      .map((client) => client.until(({ state }) => state.phase === 'finished')));
  }

  test('domyślne limity', () => {
    assert.equal(DEFAULT_OPTIONS.idleTurnsForHostChange, 2);
    assert.equal(DEFAULT_OPTIONS.hostIdleTimeoutMs, 120_000);
  });

  test('po dwóch turach z rzędu bez ruchu rola przechodzi, a stary host gra dalej', async (t) => {
    const server = await startServer(t, { turnLimitMs: 250 });
    const opened = await openGame(server, ['Ala', 'Olek']);
    const [host, guest] = opened.clients;
    await setTurn(opened, 0);
    await endTurn(guest);
    assert.deepEqual(hostChanges(guest), []);
    await guest.untilEvent('host_changed');
    assert.deepEqual(hostChanges(guest), [{ type: 'host_changed', playerId: guest.seat.playerId }]);
    assert.deepEqual(guest.updates.at(-1).events.filter(({ type }) => type === 'turn_timed_out')
      .map(({ playerId }) => playerId), [host.seat.playerId]);
    assert.equal(guest.state.hostId, guest.seat.playerId);
    assert.equal(guest.state.players.length, 2);
    await endTurn(guest);
    await endTurn(host);
    await rejected(host.send('room:kick', { targetId: guest.seat.playerId }), 'host_only');
  });

  test('własny ruch hosta zeruje licznik', async (t) => {
    const server = await startServer(t, { turnLimitMs: 250 });
    const opened = await openGame(server, ['Ala', 'Olek']);
    const [host, guest] = opened.clients;
    await setTurn(opened, 0);
    await endTurn(guest); // Pierwsza przepuszczona tura hosta.
    await endTurn(host);
    await endTurn(guest);
    await endTurn(guest); // Znowu pierwsza.
    assert.equal(guest.events.filter(({ type }) => type === 'turn_timed_out').length, 2);
    assert.deepEqual(hostChanges(guest), []);
  });

  test('rozłączenie też się liczy, a wybierany jest obecny gracz, który nie traci tur', async (t) => {
    const server = await startServer(t, { turnTimeoutMs: 40, turnLimitMs: 5000 });
    const opened = await openGame(server, ['Ala', 'Olek', 'Ewa', 'Jan']);
    const [host, away, idle, active] = opened.clients;
    away.disconnect();
    host.disconnect();
    await active.until(({ state }) => state.players.filter(({ connected }) => !connected).length === 2);
    opened.room.players[2].idleCount = 1;
    opened.room.players[0].idleCount = 1;
    await setTurn(opened, 3);
    await endTurn(active);
    await active.untilEvent('host_changed');
    assert.equal(active.state.hostId, active.seat.playerId);
    assert.equal(idle.seat.playerId === active.state.hostId, false);
  });

  test('gdy nie ma nikogo lepszego, host zostaje', async (t) => {
    const server = await startServer(t, { turnLimitMs: 40, turnTimeoutMs: 40 });
    const alone = await openGame(server, ['Ala', 'Olek']);
    alone.clients[1].disconnect();
    const allIdle = await openGame(server, ['Ewa', 'Jan']);
    await setTurn(allIdle, 1);
    const timeouts = ({ events }) => events.filter(({ type }) => type === 'turn_timed_out').length;
    await alone.clients[0].until((client) => timeouts(client) >= 8);
    assert.deepEqual(hostChanges(alone.clients[0]), []);
    await allIdle.clients[0].until((client) => timeouts(client) >= 8);
    assert.ok(hostChanges(allIdle.clients[0]).length <= 1, 'rola nie skacze między bezczynnymi');
  });

  test('po partii bezczynny host traci rolę i kolejną partię zaczyna ktoś inny', async (t) => {
    const server = await startServer(t, { hostIdleTimeoutMs: 150 });
    const opened = await openGame(server, ['Ala', 'Olek']);
    const [host, guest] = opened.clients;
    await sleep(200);
    assert.deepEqual(hostChanges(guest), [], 'w trakcie partii ten limit nie działa');
    await finishGame(opened);
    await guest.untilEvent('host_changed');
    assert.equal(guest.state.hostId, guest.seat.playerId);
    assert.equal(guest.state.phase, 'finished');
    await rejected(host.send('game:start'), 'host_only');
    await guest.ok('game:start');
    await host.until(({ state }) => state.phase === 'playing');
  });

  test('po partii działanie hosta daje mu pełny czas od nowa', async (t) => {
    const server = await startServer(t, { hostIdleTimeoutMs: 400 });
    const opened = await openGame(server, ['Ala', 'Olek', 'Ewa']);
    const [host, guest, third] = opened.clients;
    await finishGame(opened);
    await sleep(250);
    await host.ok('room:kick', { targetId: third.seat.playerId });
    await sleep(250);
    assert.deepEqual(hostChanges(guest), []);
    await guest.untilEvent('host_changed');
  });

  test('w pierwszej poczekalni host może czekać, w poczekalni po partii już nie', async (t) => {
    const server = await startServer(t, { hostIdleTimeoutMs: 100 });
    const opened = await openRoom(server, ['Ala', 'Olek']);
    const [host, guest] = opened.clients;
    await sleep(250);
    assert.deepEqual(hostChanges(guest), []);

    await host.ok('game:start');
    await guest.until(({ state }) => state.phase === 'playing');
    await finishGame(opened);
    const third = await server.connect();
    await third.ok('room:join', { code: opened.code, nick: 'Ewa' });
    assert.equal(third.state.phase, 'lobby');
    await guest.untilEvent('host_changed');
  });

  test('po partii bez innych obecnych host zostaje, a rola przechodzi po czyimś powrocie', async (t) => {
    const server = await startServer(t, { hostIdleTimeoutMs: 80 });
    const opened = await openGame(server, ['Ala', 'Olek']);
    const [host, guest] = opened.clients;
    await finishGame(opened);
    guest.disconnect();
    await host.untilEvent('player_disconnected');
    await sleep(200);
    assert.deepEqual(hostChanges(host), []);
    const back = await server.connect();
    await back.ok('room:resume', { code: opened.code, token: guest.seat.token });
    await back.untilEvent('host_changed');
    assert.equal(back.state.hostId, guest.seat.playerId);
  });
});

describe('powrót do gry', { concurrency: true }, () => {
  test('token przywraca miejsce i karty', async (t) => {
    const server = await startServer(t);
    const { clients: [host, guest], code } = await openGame(server, ['Ala', 'Olek']);
    const { hand } = guest.state.game;
    guest.disconnect();
    await host.untilEvent('player_disconnected');
    assert.equal(host.state.players[1].connected, false);

    const back = await server.connect();
    await rejected(back.send('room:resume', { code, token: 'zly' }), 'seat_not_found');
    await rejected(back.send('room:resume', { code }), 'seat_not_found');
    const seat = await back.ok('room:resume', { code, token: guest.seat.token });
    assert.equal(seat.playerId, guest.seat.playerId);
    assert.deepEqual(back.state.game.hand, hand);
    await host.untilEvent('player_reconnected');
    assert.equal(host.state.players[1].connected, true);
  });

  test('nowe połączenie zastępuje stare i nikt nie widzi rozłączenia', async (t) => {
    const server = await startServer(t);
    const { clients: [host, guest], code } = await openGame(server, ['Ala', 'Olek']);
    const second = await server.connect();
    await second.ok('room:resume', { code, token: guest.seat.token });
    await guest.until((client) => client.replaced);
    await sleep(50);
    assert.equal(host.state.players[1].connected, true);
    assert.equal(host.events.some(({ type }) => type === 'player_disconnected'), false);
  });

  test('po limicie czasu serwer dobiera i pasuje za rozłączonego', async (t) => {
    assert.equal(DEFAULT_OPTIONS.turnTimeoutMs, 30_000);
    const server = await startServer(t, { turnTimeoutMs: 60 });
    const opened = await openGame(server, ['Ala', 'Olek', 'Ewa']);
    const { active, others: [observer] } = byTurn(opened);
    // Na wierzchu talii joker: można by go zagrać, więc serwer musi spasować.
    const { drawPile } = opened.room.game;
    drawPile.push(...drawPile.splice(drawPile.findIndex(({ color }) => color === null), 1));

    const from = observer.updates.length;
    active.disconnect();
    await observer.untilEvent('turn_timed_out');
    const update = observer.updates.slice(from).find(({ events }) => events[0].type === 'turn_timed_out');
    assert.deepEqual(update.events.map(({ type }) => type),
      ['turn_timed_out', 'cards_drawn', 'player_passed', 'turn_changed']);
    assert.equal(update.events[0].reason, 'disconnected');
    assert.notEqual(observer.state.game.currentPlayerId, active.seat.playerId);
    assert.equal(opened.room.game.players.find(({ id }) => id === active.seat.playerId).hand.length, 8);
  });

  test('powrót przed upływem czasu zatrzymuje odliczanie', async (t) => {
    const server = await startServer(t, { turnTimeoutMs: 300 });
    const opened = await openGame(server, ['Ala', 'Olek']);
    const { active, others: [observer] } = byTurn(opened);
    active.disconnect();
    await observer.untilEvent('player_disconnected');
    const back = await server.connect();
    await back.ok('room:resume', { code: opened.code, token: active.seat.token });
    await sleep(450);
    assert.equal(observer.events.some(({ type }) => type === 'turn_timed_out'), false);
  });

  test('gdy nie ma nikogo, partia stoi, a potem pokój znika', async (t) => {
    const server = await startServer(t, { ...FAST, roomTimeoutMs: 400 });
    const { clients, code, room } = await openGame(server, ['Ala', 'Olek']);
    const cards = () => room.game.players.map(({ hand }) => hand.length);
    clients.forEach((client) => client.disconnect());
    await sleep(200);
    assert.deepEqual(cards(), [7, 7]);
    assert.equal(server.rooms.rooms.has(code), true);
    await sleep(500);
    assert.equal(server.rooms.rooms.has(code), false);
  });

  test('pusty pokój bez trwającej partii znika szybciej, a powrót go ratuje', async (t) => {
    assert.equal(DEFAULT_OPTIONS.roomTimeoutMs, 30 * 60_000);
    assert.equal(DEFAULT_OPTIONS.idleRoomTimeoutMs, 5 * 60_000);
    const server = await startServer(t, { idleRoomTimeoutMs: 300 });
    const { rooms } = server.rooms;
    const lobby = await openRoom(server, ['Ala']);
    const playing = await openGame(server, ['Ewa', 'Jan']);
    const finished = await openGame(server, ['Iza', 'Leon']);
    await finished.clients[1].ok('room:leave');
    const saved = await openRoom(server, ['Olek']);
    [lobby, playing, finished, saved]
      .forEach(({ clients }) => clients.forEach((client) => client.disconnect()));
    await sleep(100);
    const back = await server.connect();
    await back.ok('room:resume', { code: saved.code, token: saved.clients[0].seat.token });
    await sleep(400);
    assert.deepEqual([lobby, playing, finished, saved].map(({ code }) => rooms.has(code)),
      [false, true, false, true]);
  });

  test('w poczekalni rozłączony gracz traci miejsce po limicie czasu', async (t) => {
    const server = await startServer(t, { seatTimeoutMs: 60 });
    const { clients: [host, guest] } = await openRoom(server, ['Ala', 'Olek']);
    host.disconnect();
    await guest.untilEvent('player_left');
    assert.equal(guest.state.hostId, guest.seat.playerId);
    assert.equal(guest.state.players.length, 1);
  });

  test('w trakcie gry rozłączony gracz zachowuje miejsce', async (t) => {
    const server = await startServer(t, { seatTimeoutMs: 40 });
    const { clients: [host, guest] } = await openGame(server, ['Ala', 'Olek']);
    guest.disconnect();
    await host.untilEvent('player_disconnected');
    await sleep(150);
    assert.equal(host.state.players.length, 2);
  });
});

test('pełna partia 3 klientów: zgodne stany, bez wycieku kart i tokenów', async (t) => {
  // Ruchy idą jeden za drugim bez przerw, więc zwykły limit żądań by je zatrzymał.
  const server = await startServer(t, { requestsPerSecond: 10_000 });
  const opened = await openGame(server, ['Ala', 'Olek', 'Ewa']);
  const { clients, room } = opened;

  for (let moves = 0; room.phase === 'playing'; moves += 1) {
    assert.ok(moves < 3000, 'partia się nie kończy');
    const { active } = byTurn(opened);
    const target = room.game;
    // Stan u klienta musi dogonić serwer, zanim wybierzemy ruch.
    await active.until(({ state }) => state.game.currentPlayerId === active.seat.playerId
      && state.game.hand.length === target.currentPlayer.hand.length);
    const { playableCardIds: [cardId], canPass } = active.state.game;
    if (cardId !== undefined) await active.ok('game:play', { cardId, color: 'red', uno: true });
    else await active.ok(canPass ? 'game:pass' : 'game:draw');
  }

  await Promise.all(clients.map((client) => client.untilEvent('game_over')));
  for (const client of clients) {
    const messages = JSON.stringify(client.updates);
    for (const { seat } of clients) assert.equal(messages.includes(seat.token), false);
    for (const { events, state } of client.updates) {
      for (const event of events) {
        assert.ok(!event.cards || event.playerId === client.seat.playerId);
      }
      assert.ok(state.game?.players.every((player) => !('hand' in player)) ?? true);
    }
    const versions = client.updates.map(({ version }) => version);
    assert.deepEqual(versions, versions.toSorted((a, b) => a - b));
    assert.deepEqual(client.state.game.winnerIds, clients[0].state.game.winnerIds);
  }
});
