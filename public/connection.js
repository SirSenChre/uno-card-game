// Połączenie z serwerem i miejsce w pokoju zapamiętane w localStorage.

import { io } from '/socket.io/socket.io.esm.min.js';
import { retryWhenLimited } from './retry.js';
import { SeatAttempt } from './seat-attempt.js';

const SESSION_KEY = 'uno-session';
const NICK_KEY = 'uno-nick';
const TURN_SIGNAL_KEY = 'uno-turn-signal';
const REPLY_TIMEOUT_MS = 8000;
const NO_ANSWER_CODES = ['no_reply', 'offline'];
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

/** Czy „Sygnał tury” jest włączony na tym urządzeniu. Domyślnie tak. */
export const savedTurnSignal = {
  get: () => storage.get(TURN_SIGNAL_KEY) !== 'off',
  set: (enabled) => storage.set(TURN_SIGNAL_KEY, enabled ? 'on' : 'off'),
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
 *   onOffline(limited) połączenie zerwane, trwa ponowne łączenie; limited: serwer
 *                      odmawia, bo z tego adresu jest za dużo połączeń
 *   onSeatLost(error)  zapisane miejsce już nie istnieje albo nie udała się
 *                      ponowiona próba wejścia do pokoju
 *   onKicked()         host usunął nas z pokoju
 *   onReplaced()       miejsce przejęła inna karta lub urządzenie
 */
export function connect(handlers) {
  const socket = io();
  const attempt = new SeatAttempt(request, () => socket.connected);

  socket.on('update', handlers.onUpdate);
  socket.on('disconnect', () => handlers.onOffline(false));
  socket.on('connect_error', (error) => {
    handlers.onOffline(Boolean(error.context?.responseText?.includes('too_many_requests')));
  });
  socket.on('session_replaced', handlers.onReplaced);
  socket.on('kicked', () => {
    attempt.reset();
    forgetSeat();
    handlers.onKicked();
  });
  socket.on('connect', async () => {
    const { id } = socket;
    const isCurrent = () => socket.id === id;
    try {
      // Przy zbyt wielu żądaniach czekamy: miejsce zostaje zapisane.
      await retryWhenLimited(
        // Odpowiedź na wejście do pokoju zginęła: miejsce mogło już powstać.
        () => (attempt.isUnanswered ? remember(attempt.repeat()) : resume()),
        isCurrent,
      );
    } catch (error) {
      if (NO_ANSWER_CODES.includes(error.code) || error.code === 'too_many_requests') {
        // Jeśli jest już nowe połączenie, ono samo wróci na miejsce.
        if (isCurrent()) reconnect();
        return;
      }
      handlers.onSeatLost(error);
    }
    if (isCurrent()) handlers.onOnline();
  });

  /** Wraca na zapisane miejsce, jeśli jest. */
  async function resume() {
    const session = loadSession();
    const code = linkedCode();
    // Link do innego pokoju jest ważniejszy niż zapisane miejsce.
    if (!session || (code && code !== session.code)) return;
    try {
      await request('room:resume', session);
    } catch (error) {
      if (LOST_SEAT_CODES.includes(error.code)) storage.remove(SESSION_KEY);
      throw error;
    }
  }

  /** Zaczyna połączenie od nowa. Zerwane samo się odnawia. */
  function reconnect() {
    if (socket.connected) socket.disconnect().connect();
  }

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

  async function remember(entering) {
    const { code, token } = await entering;
    storage.set(SESSION_KEY, JSON.stringify({ code, token }));
    history.replaceState(null, '', roomLink(code));
  }

  async function enter(name, payload) {
    try {
      await remember(attempt.enter(name, payload));
    } catch (error) {
      // Połączenie trwa, a serwer milczy. Nowe połączenie samo ponowi próbę.
      if (error.code === 'no_reply') reconnect();
      throw error;
    }
  }

  return {
    request,
    create: (nick) => enter('room:create', { nick }),
    join: (code, nick) => enter('room:join', { code: code.trim().toUpperCase(), nick }),
    async leave() {
      await request('room:leave');
      forgetSeat();
    },
    reconnect: () => socket.connect(),
  };
}
