// Połączenie z serwerem i miejsce w pokoju zapamiętane w localStorage.

import { io } from '/socket.io/socket.io.esm.min.js';

const SESSION_KEY = 'uno-session';
const NICK_KEY = 'uno-nick';
const REPLY_TIMEOUT_MS = 8000;
const LOST_SEAT_CODES = ['room_not_found', 'seat_not_found'];

// Przeglądarka może blokować localStorage. Gra ma wtedy działać,
// tylko bez powrotu po odświeżeniu.
const memory = new Map();
const storage = {
  get(key) {
    try { return localStorage.getItem(key); } catch { return memory.get(key) ?? null; }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); } catch { memory.set(key, value); }
  },
  remove(key) {
    try { localStorage.removeItem(key); } catch { memory.delete(key); }
  },
};

export const savedNick = {
  get: () => storage.get(NICK_KEY) ?? '',
  set: (nick) => storage.set(NICK_KEY, nick),
};

function loadSession() {
  try {
    return JSON.parse(storage.get(SESSION_KEY));
  } catch {
    return null;
  }
}

/** Kod pokoju z linku, np. /?pokoj=ABCD. */
export function linkedCode() {
  return (new URLSearchParams(location.search).get('pokoj') ?? '').trim().toUpperCase();
}

export function roomLink(code) {
  return `${location.origin}/?pokoj=${encodeURIComponent(code)}`;
}

export class RequestError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * handlers:
 *   onUpdate(update)   nowy stan i zdarzenia
 *   onOnline()         połączono; jeśli było zapisane miejsce, już do niego wrócono
 *   onOffline()        połączenie zerwane, trwa ponowne łączenie
 *   onSeatLost(error)  zapisane miejsce już nie istnieje
 *   onKicked()         host usunął nas z pokoju
 *   onReplaced()       miejsce przejęła inna karta lub urządzenie
 */
export function connect(handlers) {
  const socket = io();

  socket.on('update', handlers.onUpdate);
  socket.on('disconnect', handlers.onOffline);
  socket.on('connect_error', handlers.onOffline);
  socket.on('session_replaced', handlers.onReplaced);
  socket.on('kicked', () => {
    forgetSeat();
    handlers.onKicked();
  });
  socket.on('connect', async () => {
    const session = loadSession();
    const code = linkedCode();
    // Link do innego pokoju jest ważniejszy niż zapisane miejsce.
    if (session && (!code || code === session.code)) {
      try {
        await request('room:resume', session);
      } catch (error) {
        if (!LOST_SEAT_CODES.includes(error.code)) {
          // Brak odpowiedzi: miejsce może nadal istnieć, więc próbujemy od nowa.
          if (socket.connected) socket.disconnect().connect();
          return;
        }
        storage.remove(SESSION_KEY);
        handlers.onSeatLost(error);
      }
    }
    handlers.onOnline();
  });

  function forgetSeat() {
    storage.remove(SESSION_KEY);
    history.replaceState(null, '', '/');
  }

  async function request(name, payload = {}) {
    // Bez tego Socket.IO wysłałby zaległe ruchy po odzyskaniu połączenia.
    if (!socket.connected) throw new RequestError('offline', 'Brak połączenia z serwerem.');
    let response;
    try {
      response = await socket.timeout(REPLY_TIMEOUT_MS).emitWithAck(name, payload);
    } catch {
      throw new RequestError('no_reply', 'Serwer nie odpowiada.');
    }
    if (!response.ok) throw new RequestError(response.code, response.message);
    return response;
  }

  async function enter(name, payload) {
    const { code, token } = await request(name, payload);
    storage.set(SESSION_KEY, JSON.stringify({ code, token }));
    history.replaceState(null, '', roomLink(code));
  }

  return {
    request,
    create: (nick) => enter('room:create', { nick }),
    join: (code, nick) => enter('room:join', { code, nick }),
    async leave() {
      await request('room:leave');
      forgetSeat();
    },
    reconnect: () => socket.connect(),
  };
}
