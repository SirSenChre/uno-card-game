import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { GameError } from './game.js';
import {
  ActiveCounter, DEFAULT_LIMITS, RequestBucket, WindowCounter, clientAddress, tooManyRequests,
} from './limits.js';
import { withLinkPreview } from './link-preview.js';
import { RoomManager } from './rooms.js';

const PUBLIC_DIR = fileURLToPath(new URL('./public', import.meta.url));

/** options: pola DEFAULT_OPTIONS z rooms.js i DEFAULT_LIMITS z limits.js. */
export function createGameServer(options = {}) {
  const limits = { ...DEFAULT_LIMITS, ...options };
  const app = express();
  app.disable('x-powered-by');
  // Grafiki się nie zmieniają, a animacje często pokazują te same karty.
  app.use('/cards', express.static(join(PUBLIC_DIR, 'cards'), { maxAge: '1d' }));
  const page = readFileSync(join(PUBLIC_DIR, 'index.html'), 'utf8');
  app.get(['/', '/index.html'], (request, response) => {
    response.set('Cache-Control', 'no-cache');
    response.type('html').send(withLinkPreview(page, request, request.query.pokoj));
  });
  app.use(express.static(PUBLIC_DIR, { index: false }));

  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    // Zerwane połączenie telefonu wykrywamy najpóźniej po ok. 20 s.
    pingInterval: 10_000,
    pingTimeout: 10_000,
    maxHttpBufferSize: 10_000,
    // Odmowa na tym etapie sprawia, że klient sam ponawia połączenie co kilka sekund.
    allowRequest: (request, callback) => {
      const allowed = !connections.isFull(clientAddress(request));
      callback(allowed ? null : 'too_many_requests', allowed);
    },
  });
  const connections = new ActiveCounter(limits.maxConnectionsPerAddress);
  io.engine.on('connection', (transportSocket) => {
    const address = clientAddress(transportSocket.request);
    // Kilka połączeń naraz mogło przejść allowRequest, zanim zostały policzone.
    if (connections.isFull(address)) {
      transportSocket.close(true);
      return;
    }
    connections.add(address);
    transportSocket.once('close', () => connections.remove(address));
  });

  const rooms = new RoomManager(options);
  const context = {
    rooms,
    limits,
    failedEntries: new WindowCounter(limits.maxFailedEntries, limits.failedEntriesWindowMs),
    newRooms: new WindowCounter(limits.maxNewRooms, limits.newRoomsWindowMs),
  };
  io.on('connection', (socket) => handleSocket(socket, context));

  return {
    httpServer,
    rooms,
    async close() {
      await io.close();
      rooms.close();
    },
  };
}

function handleSocket(socket, { rooms, limits, failedEntries, newRooms }) {
  const address = clientAddress(socket.request);
  const requests = new RequestBucket(limits);
  // Miejsce zajmowane przez to połączenie: { room, player } albo null.
  let session = null;

  const connection = {
    send: (update) => socket.emit('update', update),
    replaced() {
      session = null;
      socket.emit('session_replaced');
      socket.disconnect();
    },
    // Połączenie zostaje: usunięta osoba może wejść do innego pokoju.
    kicked() {
      session = null;
      socket.emit('kicked');
    },
  };

  /** Klient dostaje w odpowiedzi { ok: true, ... } albo { ok: false, code, message }. */
  function on(name, handler) {
    socket.on(name, (...args) => {
      const reply = typeof args.at(-1) === 'function' ? args.pop() : () => {};
      const payload = args[0] !== null && typeof args[0] === 'object' ? args[0] : {};
      try {
        if (!requests.take()) throw tooManyRequests();
        reply({ ok: true, ...handler(payload) });
      } catch (error) {
        if (error instanceof GameError) {
          reply({ ok: false, code: error.code, message: error.message });
        } else {
          console.error(`Błąd podczas obsługi ${name}:`, error);
          reply({ ok: false, code: 'internal_error', message: 'Błąd serwera.' });
        }
      }
    });
  }

  /** findAttempt(payload) zwraca miejsce z tej samej próby, gdy zgubiła się odpowiedź. */
  function onEnter(name, enter, findAttempt = () => null) {
    on(name, (payload) => {
      const repeated = findAttempt(payload);
      if (session && session.player !== repeated?.player) {
        throw new GameError('already_in_room', 'Jesteś już w pokoju.');
      }
      session = repeated ? rooms.repeat(repeated, connection) : enter(payload);
      const { room, player } = session;
      return { code: room.code, playerId: player.id, token: player.token };
    });
  }

  /**
   * Liczy próby wejścia do nieistniejących pokoi. Po wyczerpaniu limitu odpowiedź
   * nie zdradza, czy pokój istnieje. Kto ma ważny token, wraca mimo limitu, bo
   * niczego nie zgaduje, a limit mógł wyczerpać ktoś inny z tego samego adresu.
   */
  function countFailures(enter, { hasToken }) {
    const blocked = failedEntries.isFull(address);
    if (blocked && !hasToken) throw tooManyRequests();
    try {
      return enter();
    } catch (error) {
      if (blocked && error instanceof GameError) throw tooManyRequests();
      if (error.code === 'room_not_found') failedEntries.add(address);
      throw error;
    }
  }

  function createRoom({ nick, attemptId }) {
    if (newRooms.isFull(address)) throw tooManyRequests();
    const created = rooms.create(nick, connection, attemptId);
    newRooms.add(address);
    return created;
  }

  function onSession(name, handler) {
    on(name, (payload) => {
      if (!session) throw new GameError('not_in_room', 'Nie jesteś w żadnym pokoju.');
      handler(session, payload);
    });
  }

  function onMove(name, move) {
    onSession(name, ({ room, player }, payload) => {
      room.play(player, (game) => move(game, player.id, payload));
    });
  }

  onEnter('room:create',
    createRoom,
    ({ attemptId }) => rooms.findAttempt('create', attemptId));
  onEnter('room:join',
    ({ code, nick, attemptId }) => countFailures(
      () => rooms.join(code, nick, connection, attemptId), { hasToken: false }),
    ({ code, attemptId }) => rooms.findAttempt('join', attemptId, code));
  onEnter('room:resume', ({ code, token }) => countFailures(
    () => rooms.resume(code, token, connection), { hasToken: true }));
  onSession('room:leave', ({ room, player }) => {
    session = null;
    room.leave(player);
  });

  onSession('room:kick', ({ room, player }, { targetId }) => room.kick(player, targetId));

  onSession('game:start', ({ room, player }, { skipIds }) => room.start(player, skipIds));
  onMove('game:play', (game, id, { cardId, color, uno }) => game.playCard(id, cardId, { color, uno }));
  onMove('game:draw', (game, id) => game.drawCard(id));
  onMove('game:pass', (game, id) => game.pass(id));
  onMove('game:uno', (game, id) => game.declareUno(id));
  onMove('game:catch', (game, id, { targetId }) => game.catchUno(id, targetId));

  socket.on('disconnect', () => {
    session?.room.disconnect(session.player, connection);
    session = null;
  });
}

const isMainModule =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  const port = Number(process.env.PORT) || 3000;
  const { httpServer } = createGameServer();
  httpServer.on('error', (error) => {
    console.error(`Nie udało się uruchomić serwera: ${error.message}`);
    process.exit(1);
  });
  httpServer.listen(port, () => {
    console.log(`Serwer działa: http://localhost:${port}`);
  });
}
