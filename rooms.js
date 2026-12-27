// Pokoje: miejsca graczy, host, tokeny i limity czasu. Bez Socket.IO:
// połączenie to obiekt { send(update), replaced(), kicked() } dostarczony przez serwer.

import { randomBytes, randomInt } from 'node:crypto';
import { GameError, MAX_PLAYERS, MIN_PLAYERS, eventsFor, startGame } from './game.js';

export const NICK_MAX_LENGTH = 16;
export const CODE_LENGTH = 4;
// Bez znaków, które łatwo pomylić: 0/O, 1/I/L.
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const ATTEMPT_ID = /^[0-9a-f]{32}$/;

export const DEFAULT_OPTIONS = {
  // Twardy limit każdej tury, liczony od jej początku.
  turnLimitMs: 60_000,
  // Tyle ma w swojej turze rozłączony gracz, zanim serwer zagra za niego.
  turnTimeoutMs: 30_000,
  // Krótszy limit dla kogoś, kto przez rozłączenie pominął już kilka tur z rzędu.
  shortTurnTimeoutMs: 5_000,
  missedTurnsForShortTimeout: 2,
  // Po tym czasie rozłączony gracz traci miejsce, ale tylko poza trwającą partią.
  seatTimeoutMs: 2 * 60_000,
  // Po tym czasie znika pokój, w którym nikt nie jest połączony, a trwa partia.
  roomTimeoutMs: 30 * 60_000,
  // To samo bez trwającej partii. Musi wystarczyć na wysłanie linku z komunikatora,
  // bo telefon może wtedy zerwać połączenie.
  idleRoomTimeoutMs: 5 * 60_000,
  // Po tylu przepuszczonych turach z rzędu host traci rolę.
  idleTurnsForHostChange: 2,
  // Tyle ma host po partii, żeby cokolwiek zrobić, zanim rola przejdzie dalej.
  hostIdleTimeoutMs: 2 * 60_000,
  maxRooms: 1000,
};

function cleanNick(value) {
  const text = typeof value === 'string' ? value.slice(0, 200) : '';
  // \p{C} to znaki sterujące i niewidoczne, które mogłyby udawać inny nick.
  const nick = text.replace(/\p{C}/gu, '').replace(/\s+/g, ' ').trim();
  if (!nick) throw new GameError('invalid_nick', 'Podaj nick.');
  return [...nick].slice(0, NICK_MAX_LENGTH).join('').trim();
}

function cleanCode(value) {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

/** Odlicza czas, dopóki warunek jest spełniony. */
class Countdown {
  #timer = null;

  constructor(ms, action) {
    this.ms = ms;
    this.action = action;
  }

  /** ms: inny czas niż domyślny; liczy się tylko w chwili startu. */
  update(active, ms = this.ms) {
    if (!active) {
      this.cancel();
    } else if (this.#timer === null) {
      this.#timer = setTimeout(() => {
        this.#timer = null;
        this.action();
      }, ms);
    }
  }

  cancel() {
    clearTimeout(this.#timer);
    this.#timer = null;
  }
}

/**
 * Zegar jednej tury. Liczy tylko czas, w którym działa, więc po przerwie
 * rusza z tym, co zostało.
 */
class TurnClock {
  #limitMs;
  #action;
  #timer = null;
  #elapsed = 0;
  #runningSince = null;
  // Termin dla rozłączonego gracza, liczony tak jak #elapsed.
  #absentDeadline = Infinity;

  constructor(limitMs, action) {
    this.#limitMs = limitMs;
    this.#action = action;
  }

  get remainingMs() {
    return Math.max(0, Math.min(this.#limitMs, this.#absentDeadline) - this.#elapsedNow());
  }

  /** Nowa tura: pełny czas. Zegar rusza dopiero po update(). */
  reset() {
    this.stop();
    this.#elapsed = 0;
    this.#absentDeadline = Infinity;
  }

  /** absentLimitMs: czas od rozłączenia albo null, gdy gracz jest obecny. */
  update(running, absentLimitMs) {
    this.stop();
    if (absentLimitMs === null) {
      this.#absentDeadline = Infinity;
    } else if (this.#absentDeadline === Infinity) {
      this.#absentDeadline = this.#elapsed + absentLimitMs;
    }
    if (!running) return;
    this.#runningSince = performance.now();
    this.#timer = setTimeout(this.#action, this.remainingMs);
  }

  stop() {
    clearTimeout(this.#timer);
    this.#elapsed = this.#elapsedNow();
    this.#runningSince = null;
  }

  #elapsedNow() {
    return this.#elapsed + (this.#runningSince === null ? 0 : performance.now() - this.#runningSince);
  }
}

export class RoomManager {
  // Zakończone próby wejścia: attemptId -> { kind, room, player }.
  // Kto zna identyfikator, dostaje token, więc nie może on trafić do innych ani do logów.
  #attempts = new Map();

  constructor(options = {}) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
    this.rooms = new Map();
  }

  /**
   * Miejsce zajęte wcześniej w tej samej próbie albo null.
   * kind: 'create' lub 'join'; code tylko przy dołączaniu.
   */
  findAttempt(kind, attemptId, code) {
    if (attemptId === undefined) return null;
    const invalid = new GameError('invalid_attempt', 'Nieprawidłowy identyfikator próby.');
    if (typeof attemptId !== 'string' || !ATTEMPT_ID.test(attemptId)) throw invalid;
    const attempt = this.#attempts.get(attemptId);
    if (!attempt) return null;
    // Ten sam identyfikator przy innym pokoju to już inna próba.
    const sameRoom = kind === 'create' || attempt.room.code === cleanCode(code);
    if (attempt.kind !== kind || !sameRoom) throw invalid;
    return attempt;
  }

  /** Powtórzona próba: to samo miejsce i token, ewentualnie na nowym połączeniu. */
  repeat({ room, player }, connection) {
    room.attach(player, connection);
    return { room, player };
  }

  create(nick, connection, attemptId) {
    const cleaned = cleanNick(nick);
    if (this.rooms.size >= this.options.maxRooms) {
      throw new GameError('too_many_rooms', 'Serwer jest pełny. Spróbuj później.');
    }
    const room = new Room(this.#freeCode(), this.options, {
      onEmpty: () => this.rooms.delete(room.code),
      onSeatFreed: (player) => this.#attempts.delete(player.attemptId),
    });
    this.rooms.set(room.code, room);
    return this.#enter('create', room, cleaned, connection, attemptId);
  }

  join(code, nick, connection, attemptId) {
    return this.#enter('join', this.#find(code), cleanNick(nick), connection, attemptId);
  }

  resume(code, token, connection) {
    const room = this.#find(code);
    return { room, player: room.resume(token, connection) };
  }

  close() {
    for (const room of this.rooms.values()) room.close();
    this.rooms.clear();
  }

  #enter(kind, room, nick, connection, attemptId) {
    const player = room.join(nick, connection);
    if (attemptId !== undefined) {
      player.attemptId = attemptId;
      this.#attempts.set(attemptId, { kind, room, player });
    }
    return { room, player };
  }

  #find(code) {
    const room = this.rooms.get(cleanCode(code));
    if (!room) throw new GameError('room_not_found', 'Nie ma takiego pokoju.');
    return room;
  }

  #freeCode() {
    let code;
    do {
      code = Array.from({ length: CODE_LENGTH }, () =>
        CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    } while (this.rooms.has(code));
    return code;
  }
}

class Room {
  #options;
  #onEmpty;
  #onSeatFreed;
  #turnClock;
  #roomCountdown;
  #hostCountdown;
  // W pierwszej poczekalni host może spokojnie czekać na znajomych.
  #hasPlayed = false;
  #version = 0;

  constructor(code, options, { onEmpty, onSeatFreed }) {
    this.code = code;
    this.players = [];
    this.hostId = null;
    this.game = null;
    this.#options = options;
    this.#onEmpty = onEmpty;
    this.#onSeatFreed = onSeatFreed;
    this.#turnClock = new TurnClock(options.turnLimitMs, () => this.#endTurnByTimeout());
    this.#roomCountdown = new Countdown(options.roomTimeoutMs, () => this.close());
    this.#hostCountdown = new Countdown(options.hostIdleTimeoutMs, () => this.#endHostIdleTime());
  }

  get phase() {
    return this.game?.phase ?? 'lobby';
  }

  join(nick, connection) {
    if (this.phase === 'playing') {
      throw new GameError('game_in_progress', 'W tym pokoju trwa już gra.');
    }
    if (this.players.length >= MAX_PLAYERS) {
      throw new GameError('room_full', 'Pokój jest pełny.');
    }
    const key = nick.toLocaleLowerCase('pl');
    if (this.players.some((player) => player.nick.toLocaleLowerCase('pl') === key)) {
      throw new GameError('nick_taken', 'Ten nick jest już zajęty.');
    }

    const player = {
      id: randomBytes(6).toString('hex'),
      token: randomBytes(32).toString('base64url'),
      nick,
      connection,
      // Kolejne tury pominięte z powodu rozłączenia.
      missedTurns: 0,
      // Ile razy z rzędu nie zrobił nic, choć na niego czekano: tury zakończone
      // przez limit i bezczynność hosta po partii. Własny ruch to zeruje.
      idleCount: 0,
    };
    player.seatCountdown = new Countdown(this.#options.seatTimeoutMs, () => this.leave(player));
    this.players.push(player);
    this.hostId ??= player.id;
    // Nowa osoba po zakończonej partii: wszyscy wracają do poczekalni.
    this.game = null;
    this.#commit([{ type: 'player_joined', playerId: player.id, nick }]);
    return player;
  }

  resume(token, connection) {
    const player = typeof token === 'string' && this.players.find((other) => other.token === token);
    if (!player) throw new GameError('seat_not_found', 'Twoje miejsce w pokoju wygasło.');
    this.attach(player, connection);
    return player;
  }

  /** Podłącza gracza do jego miejsca. Poprzednie połączenie, jeśli było, traci je. */
  attach(player, connection) {
    const previous = player.connection;
    player.connection = connection;
    player.missedTurns = 0;
    if (previous && previous !== connection) previous.replaced();
    this.#commit(previous ? [] : [{ type: 'player_reconnected', playerId: player.id }]);
  }

  disconnect(player, connection) {
    // Stare połączenie mogło już zostać zastąpione nowym.
    if (player.connection !== connection) return;
    player.connection = null;
    this.#commit([{ type: 'player_disconnected', playerId: player.id }]);
  }

  leave(player) {
    this.#remove(player, 'player_left');
  }

  /** Host usuwa gracza z pokoju, także w trakcie partii. */
  kick(player, targetId) {
    if (player.id !== this.hostId) {
      throw new GameError('host_only', 'Gracza może usunąć tylko host.');
    }
    this.#noteHostActivity(player);
    if (targetId === player.id) {
      throw new GameError('cannot_kick_self', 'Nie możesz usunąć siebie. Możesz wyjść z pokoju.');
    }
    const target = this.players.find(({ id }) => id === targetId);
    if (!target) throw new GameError('player_not_found', 'Tej osoby nie ma już w pokoju.');
    target.connection?.kicked();
    this.#remove(target, 'player_kicked');
  }

  #remove(player, eventType) {
    if (!this.players.includes(player)) return;
    this.#freeSeat(player);
    player.connection = null;
    this.players = this.players.filter((other) => other !== player);
    if (this.players.length === 0) {
      this.close();
      return;
    }

    const events = [{ type: eventType, playerId: player.id, nick: player.nick }];
    if (this.phase === 'playing') events.push(...this.game.removePlayer(player.id));
    if (this.hostId === player.id) {
      // Najlepiej ktoś obecny, bo nieobecny host nie zacząłby gry.
      events.push(this.#setHost(this.#hostCandidate() ?? this.players[0]));
    }
    this.#commit(events);
  }

  #setHost(player) {
    this.hostId = player.id;
    // Nowy host dostaje pełny czas.
    this.#hostCountdown.cancel();
    return { type: 'host_changed', playerId: player.id };
  }

  /** Obecna osoba inna niż host, która najrzadziej przepuszcza swoje tury. */
  #hostCandidate() {
    return this.players
      .filter(({ id, connection }) => connection && id !== this.hostId)
      .sort((a, b) => a.idleCount - b.idleCount)[0];
  }

  #noteHostActivity(host) {
    host.idleCount = 0;
    this.#hostCountdown.cancel();
    this.#updateCountdowns();
  }

  /** Po partii host nic nie zrobił, więc mógłby na stałe zablokować następną. */
  #endHostIdleTime() {
    const host = this.players.find(({ id }) => id === this.hostId);
    // Dzięki temu rola krąży, aż trafi na kogoś aktywnego.
    host.idleCount += 1;
    const next = this.#hostCandidate();
    if (next) this.#commit([this.#setHost(next)]);
    else this.#updateCountdowns();
  }

  /** Zdarzenia zmiany hosta, który przepuszcza swoje tury, albo pusta lista. */
  #replaceIdleHost(player) {
    if (player.id !== this.hostId) return [];
    if (player.idleCount < this.#options.idleTurnsForHostChange) return [];
    const next = this.#hostCandidate();
    if (!next) return [];
    // Gdy wszyscy obecni są tak samo bezczynni, rola nie skacze między nimi co turę.
    if (player.connection && next.idleCount >= player.idleCount) return [];
    return [this.#setHost(next)];
  }

  /**
   * Rozpoczyna pierwszą partię albo kolejną („Jeszcze raz”).
   * skipIds: osoby, które host zgodził się pominąć. Tracą miejsce tylko te,
   * które nadal są rozłączone, bo ktoś mógł w międzyczasie wrócić.
   */
  start(player, skipIds = []) {
    if (player.id !== this.hostId) {
      throw new GameError('host_only', 'Grę może rozpocząć tylko host.');
    }
    this.#noteHostActivity(player);
    if (this.phase === 'playing') {
      throw new GameError('game_in_progress', 'Gra już trwa.');
    }
    const skipped = Array.isArray(skipIds)
      ? this.players.filter(({ id, connection }) => !connection && skipIds.includes(id))
      : [];
    const playing = this.players.filter((other) => !skipped.includes(other));
    if (skipped.length > 0 && playing.length < MIN_PLAYERS) {
      throw new GameError('not_enough_players',
        `Bez nieobecnych zostałoby za mało osób. Potrzeba co najmniej ${MIN_PLAYERS}.`);
    }

    const { game, events } = startGame(playing.map(({ id }) => id));
    skipped.forEach((other) => this.#freeSeat(other));
    this.players = playing;
    this.game = game;
    this.#hasPlayed = true;
    playing.forEach((other) => { other.idleCount = 0; });
    this.nicks = new Map(playing.map(({ id, nick }) => [id, nick]));
    this.#commit([
      ...skipped.map(({ id, nick }) => ({ type: 'player_skipped', playerId: id, nick })),
      ...events,
    ]);
  }

  /** action(game) wykonuje ruch gracza i zwraca zdarzenia albo rzuca GameError. */
  play(player, action) {
    if (!this.game) throw new GameError('game_not_started', 'Gra jeszcze się nie zaczęła.');
    const events = action(this.game);
    player.idleCount = 0;
    this.#commit(events);
  }

  close() {
    this.#turnClock.stop();
    this.#roomCountdown.cancel();
    this.#hostCountdown.cancel();
    this.players.forEach((player) => this.#freeSeat(player));
    this.#onEmpty();
  }

  #freeSeat(player) {
    player.seatCountdown.cancel();
    this.#onSeatFreed(player);
  }

  /** Czas minął: serwer dobiera, jeśli gracz jeszcze tego nie zrobił, i pasuje. */
  #endTurnByTimeout() {
    const { game } = this;
    const { id } = game.currentPlayer;
    const player = this.#currentPlayer();
    const reason = player.connection ? 'idle' : 'disconnected';
    if (reason === 'disconnected') player.missedTurns += 1;
    player.idleCount += 1;
    const events = [{ type: 'turn_timed_out', playerId: id, reason }];
    if (game.drawnCardId === null) events.push(...game.drawCard(id));
    if (game.drawnCardId !== null) events.push(...game.pass(id));
    events.push(...this.#replaceIdleHost(player));
    this.#commit(events);
  }

  #currentPlayer() {
    return this.players.find(({ id }) => id === this.game.currentPlayer.id);
  }

  #absentLimitMs({ connection, missedTurns }) {
    if (connection) return null;
    return missedTurns >= this.#options.missedTurnsForShortTimeout
      ? this.#options.shortTurnTimeoutMs
      : this.#options.turnTimeoutMs;
  }

  /** Po każdej zmianie: aktualizuje odliczanie i wysyła stan ze zdarzeniami. */
  #commit(events) {
    this.#version += 1;
    if (events.some(({ type }) => type === 'turn_changed')) this.#turnClock.reset();
    this.#updateCountdowns();
    for (const player of this.players) {
      player.connection?.send({
        version: this.#version,
        state: this.#stateFor(player),
        events: eventsFor(events, player.id),
      });
    }
  }

  #updateCountdowns() {
    const playing = this.phase === 'playing';
    const anyoneHere = this.players.some(({ connection }) => connection);

    // Gdy nie ma nikogo, nikt nie czeka: partia i zegar stoją do czyjegoś powrotu.
    this.#turnClock.update(playing && anyoneHere,
      playing ? this.#absentLimitMs(this.#currentPlayer()) : null);
    this.#roomCountdown.update(!anyoneHere,
      playing ? this.#options.roomTimeoutMs : this.#options.idleRoomTimeoutMs);
    this.#hostCountdown.update(!playing && anyoneHere && this.#hasPlayed);
    for (const player of this.players) {
      player.seatCountdown.update(!playing && anyoneHere && !player.connection);
    }
  }

  /** Pola wymienione jawnie, żeby token nigdy nie trafił do innych. */
  #stateFor(player) {
    const view = this.game?.viewFor(player.id) ?? null;
    return {
      code: this.code,
      phase: this.phase,
      playerId: player.id,
      hostId: this.hostId,
      // Pozostały czas, a nie godzina, bo zegary urządzeń się różnią.
      turnRemainingMs: this.phase === 'playing' ? Math.ceil(this.#turnClock.remainingMs) : null,
      players: this.players.map(({ id, nick, connection }) => ({
        id, nick, connected: connection !== null,
      })),
      game: view && {
        ...view,
        // Po partii ktoś mógł wyjść z pokoju, a nadal jest w wynikach.
        players: view.players.map((other) => ({ ...other, nick: this.nicks.get(other.id) })),
      },
    };
  }
}
