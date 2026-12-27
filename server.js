import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { GameError } from './game.js';
import { RoomManager } from './rooms.js';

const PUBLIC_DIR = fileURLToPath(new URL('./public', import.meta.url));

export function createGameServer(roomOptions) {
  const app = express();
  app.disable('x-powered-by');
  // Grafiki się nie zmieniają, a animacje często pokazują te same karty.
  app.use('/cards', express.static(join(PUBLIC_DIR, 'cards'), { maxAge: '1d' }));
  app.use(express.static(PUBLIC_DIR));

  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    // Zerwane połączenie telefonu wykrywamy najpóźniej po ok. 20 s.
    pingInterval: 10_000,
    pingTimeout: 10_000,
    maxHttpBufferSize: 10_000,
  });
  const rooms = new RoomManager(roomOptions);
  io.on('connection', (socket) => handleSocket(socket, rooms));

  return {
    httpServer,
    rooms,
    async close() {
      await io.close();
      rooms.close();
    },
  };
}

function handleSocket(socket, rooms) {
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
    ({ nick, attemptId }) => rooms.create(nick, connection, attemptId),
    ({ attemptId }) => rooms.findAttempt('create', attemptId));
  onEnter('room:join',
    ({ code, nick, attemptId }) => rooms.join(code, nick, connection, attemptId),
    ({ code, attemptId }) => rooms.findAttempt('join', attemptId, code));
  onEnter('room:resume', ({ code, token }) => rooms.resume(code, token, connection));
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
