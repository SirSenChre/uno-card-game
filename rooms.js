// Pokoje: miejsca graczy, host, tokeny i limity czasu. Bez Socket.IO:
// połączenie to obiekt { send(update), replaced(), kicked() } dostarczony przez serwer.

import { randomBytes, randomInt } from 'node:crypto';
import { GameError, MAX_PLAYERS, MIN_PLAYERS, eventsFor, startGame } from './game.js';

export const NICK_MAX_LENGTH = 16;
export const CODE_LENGTH = 4;
// Bez znaków, które łatwo pomylić: 0/O, 1/I/L.
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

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
  // Po tym czasie znika pokój, w którym nikt nie jest połączony.
  roomTimeoutMs: 30 * 60_000,
  maxRooms: 1000,
};

function cleanNick(value) {
  const text = typeof value === 'string' ? value.slice(0, 200) : '';
  // \p{C} to znaki sterujące i niewidoczne, które mogłyby udawać inny nick.
  const nick = text.replace(/\p{C}/gu, '').replace(/\s+/g, ' ').trim();
  if (!nick) throw new GameError('invalid_nick', 'Podaj nick.');
  return [...nick].slice(0, NICK_MAX_LENGTH).join('').trim();
}

/** Odlicza czas, dopóki warunek jest spełniony. */
class Countdown {
  #timer = null;

  constructor(ms, action) {
    this.ms = ms;
    this.action = action;
  }

  update(active) {
    if (!active) {
      this.cancel();
    } else if (this.#timer === null) {
      this.#timer = setTimeout(() => {
        this.#timer = null;
        this.action();
      }, this.ms);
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
  constructor(options = {}) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
    this.rooms = new Map();
  }

  create(nick, connection) {
    const cleaned = cleanNick(nick);
    if (this.rooms.size >= this.options.maxRooms) {
      throw new GameError('too_many_rooms', 'Serwer jest pełny. Spróbuj później.');
    }
    const room = new Room(this.#freeCode(), this.options, () => this.rooms.delete(room.code));
    this.rooms.set(room.code, room);
    return { room, player: room.join(cleaned, connection) };
  }

  join(code, nick, connection) {
    const room = this.#find(code);
    return { room, player: room.join(cleanNick(nick), connection) };
  }

  resume(code, token, connection) {
    const room = this.#find(code);
    return { room, player: room.resume(token, connection) };
  }

  close() {
    for (const room of this.rooms.values()) room.close();
    this.rooms.clear();
  }

  #find(code) {
    const room = typeof code === 'string' && this.rooms.get(code.trim().toUpperCase());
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
  #turnClock;
  #roomCountdown;
  #version = 0;

  constructor(code, options, onEmpty) {
    this.code = code;
    this.players = [];
    this.hostId = null;
    this.game = null;
    this.#options = options;
    this.#onEmpty = onEmpty;
    this.#turnClock = new TurnClock(options.turnLimitMs, () => this.#endTurnByTimeout());
    this.#roomCountdown = new Countdown(options.roomTimeoutMs, () => this.close());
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

    const previous = player.connection;
    player.connection = connection;
    player.missedTurns = 0;
    if (previous && previous !== connection) previous.replaced();
    this.#commit(previous ? [] : [{ type: 'player_reconnected', playerId: player.id }]);
    return player;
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
    player.seatCountdown.cancel();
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
      this.hostId = (this.players.find(({ connection }) => connection) ?? this.players[0]).id;
      events.push({ type: 'host_changed', playerId: this.hostId });
    }
    this.#commit(events);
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
    for (const { seatCountdown } of skipped) seatCountdown.cancel();
    this.players = playing;
    this.game = game;
    this.nicks = new Map(playing.map(({ id, nick }) => [id, nick]));
    this.#commit([
      ...skipped.map(({ id, nick }) => ({ type: 'player_skipped', playerId: id, nick })),
      ...events,
    ]);
  }

  /** action(game) wykonuje ruch i zwraca zdarzenia. */
  play(action) {
    if (!this.game) throw new GameError('game_not_started', 'Gra jeszcze się nie zaczęła.');
    this.#commit(action(this.game));
  }

  close() {
    this.#turnClock.stop();
    this.#roomCountdown.cancel();
    for (const player of this.players) player.seatCountdown.cancel();
    this.#onEmpty();
  }

  /** Czas minął: serwer dobiera, jeśli gracz jeszcze tego nie zrobił, i pasuje. */
  #endTurnByTimeout() {
    const { game } = this;
    const { id } = game.currentPlayer;
    const player = this.#currentPlayer();
    const reason = player.connection ? 'idle' : 'disconnected';
    if (reason === 'disconnected') player.missedTurns += 1;
    const events = [{ type: 'turn_timed_out', playerId: id, reason }];
    if (game.drawnCardId === null) events.push(...game.drawCard(id));
    if (game.drawnCardId !== null) events.push(...game.pass(id));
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
    this.#roomCountdown.update(!anyoneHere);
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
