import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, test } from 'node:test';
import {
  ActiveCounter, DEFAULT_LIMITS, RequestBucket, WindowCounter, clientAddress,
} from '../limits.js';
import { retryWhenLimited } from '../public/retry.js';
import { startServer } from './client.js';

const NOBODY = 'ZZZZ';

async function limited(promise) {
  const { ok, code, message } = await promise;
  assert.deepEqual({ ok, code }, { ok: false, code: 'too_many_requests' });
  assert.equal(typeof message, 'string');
}

/** Kody odpowiedzi na kolejne, powtarzane żądanie. */
async function codes(client, count, name, payload) {
  const replies = await Promise.all(Array.from({ length: count }, () => client.send(name, payload)));
  return replies.map(({ code }) => code);
}

describe('liczniki', () => {
  test('domyślne limity', () => {
    assert.deepEqual(DEFAULT_LIMITS, {
      requestBurst: 20,
      requestsPerSecond: 10,
      maxFailedEntries: 20,
      failedEntriesWindowMs: 60_000,
      maxNewRooms: 10,
      newRoomsWindowMs: 600_000,
      maxConnectionsPerAddress: 40,
    });
  });

  test('seria żądań, a potem stałe tempo', () => {
    let time = 0;
    const bucket = new RequestBucket(DEFAULT_LIMITS, () => time);
    const taken = (count) => Array.from({ length: count }, () => bucket.take()).filter(Boolean).length;
    assert.equal(taken(30), 20);
    time += 1000;
    assert.equal(taken(30), 10);
    time += 60_000;
    assert.equal(taken(30), 20);
  });

  test('okno się przesuwa, a wygasłe wpisy znikają', () => {
    let time = 0;
    const counter = new WindowCounter(2, 1000, () => time);
    counter.add('a');
    time = 600;
    counter.add('a');
    assert.equal(counter.isFull('a'), true);
    assert.equal(counter.isFull('b'), false);
    time = 1001;
    assert.equal(counter.isFull('a'), false);
    for (let i = 0; i < 500; i += 1) counter.add(`adres ${i}`);
    time = 3000;
    counter.add('b');
    assert.equal(counter.size, 1);
  });

  test('licznik połączeń nie pamięta adresów, z których nikogo już nie ma', () => {
    const counter = new ActiveCounter(2);
    counter.add('a');
    counter.add('a');
    assert.equal(counter.isFull('a'), true);
    counter.remove('a');
    assert.equal(counter.isFull('a'), false);
    counter.remove('a');
    assert.equal(counter.size, 0);
  });
});

describe('adres klienta', () => {
  const address = (remoteAddress, header) => clientAddress({
    socket: { remoteAddress }, headers: header === undefined ? {} : { 'cf-connecting-ip': header },
  });

  test('nagłówek liczy się tylko w połączeniu z localhost', () => {
    for (const local of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
      assert.equal(address(local, '203.0.113.7'), '203.0.113.7');
    }
    for (const remote of ['192.168.1.5', '::ffff:192.168.1.5']) {
      assert.equal(address(remote, '203.0.113.7'), '192.168.1.5');
    }
  });

  test('zły nagłówek jest pomijany', () => {
    for (const header of ['', 'x', '1.2.3.4, 5.6.7.8', '1.2.3.4:80', undefined]) {
      assert.equal(address('127.0.0.1', header), '127.0.0.1');
    }
  });

  test('IPv6 jest grupowany po /64', () => {
    const first = address('127.0.0.1', '2001:db8:1:2:aaaa::1');
    assert.equal(first, '2001:db8:1:2::/64');
    assert.equal(address('2001:0DB8:0001:0002:ffff:1:2:3'), first);
    assert.notEqual(address('2001:db8:1:3::1'), first);
    assert.equal(address('fe80::1%eth0'), 'fe80:0:0:0::/64');
    assert.equal(address('127.0.0.1', '::ffff:203.0.113.7'), '203.0.113.7');
  });
});

describe('limity na serwerze', { concurrency: true }, () => {
  test('za szybkie żądania są odrzucane, a po chwili znowu działają', async (t) => {
    const server = await startServer(t, { requestBurst: 5, requestsPerSecond: 20 });
    const client = await server.connect();
    const replies = await codes(client, 8, 'game:draw');
    assert.deepEqual(replies.slice(0, 5), Array(5).fill('not_in_room'));
    assert.equal(replies.at(-1), 'too_many_requests');
    // Inne połączenie ma własny limit.
    await (await server.connect()).ok('room:create', { nick: 'Ala' });
    await sleep(150);
    await client.ok('room:create', { nick: 'Olek' });
  });

  test('zgadywanie kodów: dołączanie i powroty mają wspólny limit na adres', async (t) => {
    const server = await startServer(t, { maxFailedEntries: 6 });
    const host = await server.connect('203.0.113.1');
    const { code, token } = await host.ok('room:create', { nick: 'Ala' });

    const guesser = await server.connect('203.0.113.7');
    assert.deepEqual(await codes(guesser, 3, 'room:join', { code: NOBODY, nick: 'X' }),
      Array(3).fill('room_not_found'));
    const other = await server.connect('203.0.113.7');
    assert.deepEqual(await codes(other, 3, 'room:resume', { code: NOBODY, token: 'x' }),
      Array(3).fill('room_not_found'));

    // Odpowiedź nie może zdradzać, czy pokój istnieje.
    for (const target of [code, NOBODY]) {
      await limited(other.send('room:join', { code: target, nick: 'X' }));
      await limited(other.send('room:resume', { code: target, token: 'x' }));
    }
    // Ważny token to nie zgadywanie, a pozostałe adresy mają własny limit.
    await other.ok('room:resume', { code, token });
    await (await server.connect('203.0.113.8')).ok('room:join', { code, nick: 'Ewa' });
  });

  test('po upływie okna można próbować dalej', async (t) => {
    const server = await startServer(t, { maxFailedEntries: 1, failedEntriesWindowMs: 100 });
    const client = await server.connect();
    const join = () => client.send('room:join', { code: NOBODY, nick: 'X' });
    assert.equal((await join()).code, 'room_not_found');
    await limited(join());
    await sleep(120);
    assert.equal((await join()).code, 'room_not_found');
  });

  test('udane wejścia, powroty i inne błędy nie zużywają limitu prób', async (t) => {
    const server = await startServer(t, { maxFailedEntries: 1, requestBurst: 100 });
    const host = await server.connect();
    const { code, token } = await host.ok('room:create', { nick: 'Ala' });
    const guest = await server.connect();
    for (let i = 0; i < 5; i += 1) {
      assert.equal((await guest.send('room:join', { code, nick: 'Ala' })).code, 'nick_taken');
      await guest.ok('room:join', { code, nick: 'Olek' });
      await guest.ok('room:leave');
      const back = await server.connect();
      await back.ok('room:resume', { code, token });
    }
    assert.equal((await guest.send('room:join', { code: NOBODY, nick: 'X' })).code, 'room_not_found');
  });

  test('nowe pokoje: błędy i powtórzona próba się nie liczą', async (t) => {
    const server = await startServer(t, { maxNewRooms: 2 });
    const attempt = { nick: 'Ala', attemptId: 'a'.repeat(32) };
    const first = await server.connect();
    assert.equal((await first.send('room:create', { nick: '' })).code, 'invalid_nick');
    const seat = await first.ok('room:create', attempt);
    const second = await server.connect();
    await second.ok('room:create', { nick: 'Olek' });
    const third = await server.connect();
    await limited(third.send('room:create', { nick: 'Ewa' }));
    assert.equal(server.rooms.rooms.size, 2);
    assert.equal((await third.ok('room:create', attempt)).token, seat.token);
    await (await server.connect('203.0.113.8')).ok('room:create', { nick: 'Jan' });
  });

  test('jednoczesne połączenia z jednego adresu', async (t) => {
    const server = await startServer(t, { maxConnectionsPerAddress: 3 });
    const address = '203.0.113.7';
    // Wszystkie naraz, żeby sprawdzić też wyścig.
    const clients = Array.from({ length: 8 }, () => server.open(address));
    const connected = await Promise.all(clients.map(({ socket }) => Promise.race([
      once(socket, 'connect').then(() => true),
      new Promise((resolve) => {
        socket.once('connect_error', () => resolve(false));
        socket.once('disconnect', () => resolve(false));
      }),
    ])));
    await sleep(50);
    assert.equal(clients.filter(({ socket }) => socket.connected).length, 3, String(connected));
    await server.connect('203.0.113.8');

    clients.forEach((client) => client.disconnect());
    await sleep(50);
    await server.connect(address);
  });
});

describe('ponawianie po odmowie', () => {
  const failure = (code) => Object.assign(new Error(code), { code });
  function setup(replies) {
    const waits = [];
    const action = async () => {
      const reply = replies.shift();
      if (typeof reply === 'string') throw failure(reply);
      return reply;
    };
    return { waits, run: (isCurrent = () => true) => retryWhenLimited(action, isCurrent, async (ms) => { waits.push(ms); }) };
  }

  test('odstęp rośnie do 15 s, aż się uda', async () => {
    const { waits, run } = setup([...Array(5).fill('too_many_requests'), { ok: true }]);
    assert.deepEqual(await run(), { ok: true });
    assert.deepEqual(waits, [2000, 4000, 8000, 15_000, 15_000]);
  });

  test('inny błąd i utrata połączenia przerywają próby', async () => {
    const lost = setup(['too_many_requests', 'seat_not_found']);
    await assert.rejects(lost.run(), { code: 'seat_not_found' });
    const offline = setup(['too_many_requests', { ok: true }]);
    await assert.rejects(offline.run(() => false), { code: 'too_many_requests' });
    assert.equal(offline.waits.length, 1);
  });
});

test('10 osób z jednego adresu zakłada pokój, gra i wraca przy domyślnych limitach', async (t) => {
  const PACE_MS = 12;
  const address = '203.0.113.7';
  const server = await startServer(t);
  const players = [];
  const replies = [];
  const send = async (client, name, payload) => {
    const response = await client.send(name, payload);
    replies.push(response.code);
    assert.equal(response.ok, true, `${name}: ${response.code}`);
    return response;
  };

  let code;
  for (let i = 0; i < 10; i += 1) {
    const client = await server.connect(address);
    const seat = await send(client, code ? 'room:join' : 'room:create', { code, nick: `Gracz ${i}` });
    code = seat.code;
    players.push({ client, seat });
  }
  const room = server.rooms.rooms.get(code);
  await send(players[0].client, 'game:start');

  /** Zrywa wszystkie połączenia naraz, jak przy utracie sieci domowej. */
  async function reconnectAll() {
    players.forEach(({ client }) => client.disconnect());
    await Promise.all(players.map(async (player) => {
      player.client = await server.connect(address);
      await send(player.client, 'room:resume', { code, token: player.seat.token });
    }));
    assert.ok(room.players.every(({ connection }) => connection));
  }

  for (let moves = 0; room.phase === 'playing'; moves += 1) {
    assert.ok(moves < 5000, 'partia się nie kończy');
    if (moves === 30 || moves === 60) await reconnectAll();
    const { currentPlayer, topCard } = room.game;
    const { client } = players.find(({ seat }) => seat.playerId === currentPlayer.id);
    await client.until(({ state }) => state?.game?.currentPlayerId === currentPlayer.id
      && state.game.topCard.id === topCard.id && state.game.hand.length === currentPlayer.hand.length);
    const { playableCardIds: [cardId], canPass } = client.state.game;
    if (cardId !== undefined) await send(client, 'game:play', { cardId, color: 'red', uno: true });
    else await send(client, canPass ? 'game:pass' : 'game:draw');
    await sleep(PACE_MS);
  }
  await reconnectAll();
  await send(players[0].client, 'game:start');
  assert.equal(room.phase, 'playing');
  assert.equal(replies.includes('too_many_requests'), false);
});
