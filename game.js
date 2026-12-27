// Czysta logika UNO: bez sieci, zegarów i nazw graczy.
//
// Każdy ruch zwraca uporządkowaną listę zdarzeń albo rzuca GameError,
// nie zmieniając stanu. Zdarzenia i stan zawierają tajne karty, dlatego do
// graczy wolno wysyłać tylko wynik viewFor() i eventsFor().

import { randomInt as cryptoRandomInt } from 'node:crypto';
import { COLORS, COLOR_VALUES, WILD_VALUES } from './public/cards.js';

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 10;
export const HAND_SIZE = 7;
export const UNO_PENALTY = 2;

const DRAW_PENALTIES = { draw_2: 2, wild_draw_4: 4 };
const WILD_COPIES = 4;

export class GameError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'GameError';
    this.code = code;
  }
}

/** Pełna, nieprzetasowana talia 108 kart. Jokery mają color === null. */
export function createDeck() {
  const faces = [
    ...COLORS.flatMap((color) => COLOR_VALUES.flatMap((value) =>
      Array.from({ length: value === '0' ? 1 : 2 }, () => ({ color, value })))),
    ...WILD_VALUES.flatMap((value) =>
      Array.from({ length: WILD_COPIES }, () => ({ color: null, value }))),
  ];
  return faces.map((face, id) => Object.freeze({ id, ...face }));
}

export function isWild(card) {
  return WILD_VALUES.includes(card.value);
}

function isNumber(card) {
  return /^[0-9]$/.test(card.value);
}

/** Zdarzenia w wersji dla danego gracza: bez kart dobranych przez innych. */
export function eventsFor(events, viewerId) {
  return events.map((event) => {
    const { cards, ...publicEvent } = event;
    return cards && event.playerId === viewerId ? { ...publicEvent, cards } : publicEvent;
  });
}

/**
 * Tasuje, rozdaje i odkrywa pierwszą kartę.
 * randomInt(max) zwraca liczbę całkowitą od 0 do max - 1.
 */
export function startGame(playerIds, { randomInt = (max) => cryptoRandomInt(max) } = {}) {
  if (playerIds.length < MIN_PLAYERS || playerIds.length > MAX_PLAYERS) {
    throw new GameError('invalid_player_count', `W grze musi być od ${MIN_PLAYERS} do ${MAX_PLAYERS} graczy.`);
  }
  if (new Set(playerIds).size !== playerIds.length) {
    throw new GameError('duplicate_player', 'Gracze nie mogą się powtarzać.');
  }

  const game = new Game(playerIds, randomInt);
  const events = [
    { type: 'game_started', playerIds: [...playerIds], handSize: HAND_SIZE },
    { type: 'first_card', card: game.topCard },
    { type: 'turn_changed', playerId: game.currentPlayer.id },
  ];
  return { game, events };
}

class Game {
  constructor(playerIds, randomInt) {
    this.randomInt = randomInt;
    this.players = playerIds.map((id) => ({ id, hand: [], saidUno: false }));
    this.drawPile = this.#shuffle(createDeck());
    for (const player of this.players) {
      player.hand = this.drawPile.splice(-HAND_SIZE);
    }
    // Pierwsza cyfra od góry talii. Po rozdaniu zawsze jakaś zostaje:
    // cyfr jest 76, a 10 graczy dostaje łącznie 70 kart.
    const firstIndex = this.drawPile.findLastIndex(isNumber);
    this.discardPile = this.drawPile.splice(firstIndex, 1);
    this.currentColor = this.topCard.color;
    this.direction = 1;
    this.turnIndex = randomInt(this.players.length);
    this.phase = 'playing';
    // Karta dobrana w tej turze, którą można jeszcze zagrać albo spasować.
    this.drawnCardId = null;
    // Gracz, który ma jedną kartę, nie zgłosił UNO i można go złapać.
    this.unoPendingId = null;
    // Kolejne tury bez ruchu, bo nie było czego dobrać.
    this.emptyTurns = 0;
    this.winnerIds = [];
    this.endReason = null;
  }

  get topCard() {
    return this.discardPile.at(-1);
  }

  get currentPlayer() {
    return this.players[this.turnIndex];
  }

  canPlay(card) {
    return isWild(card) || card.color === this.currentColor || card.value === this.topCard.value;
  }

  /**
   * color: kolor wybrany dla jokera.
   * uno: czy gracz zgłasza UNO razem z zagraniem przedostatniej karty.
   */
  playCard(playerId, cardId, { color = null, uno = false } = {}) {
    const player = this.#requireTurn(playerId);
    const card = player.hand.find(({ id }) => id === cardId);
    if (!card) {
      throw new GameError('card_not_in_hand', 'Nie masz tej karty.');
    }
    if (this.drawnCardId !== null && cardId !== this.drawnCardId) {
      throw new GameError('only_drawn_card', 'Po dobraniu możesz zagrać tylko dobraną kartę.');
    }
    if (!this.canPlay(card)) {
      throw new GameError('card_not_playable', 'Ta karta nie pasuje.');
    }
    if (isWild(card) && !COLORS.includes(color)) {
      throw new GameError('color_required', 'Wybierz kolor.');
    }

    this.#beginMove();
    this.emptyTurns = 0;
    player.hand = player.hand.filter((other) => other !== card);
    player.saidUno = false;
    this.discardPile.push(card);
    this.currentColor = isWild(card) ? color : card.color;

    const events = [{ type: 'card_played', playerId, card, cardsLeft: player.hand.length }];
    if (isWild(card)) {
      events.push({ type: 'color_chosen', playerId, color });
    }
    if (player.hand.length === 0) {
      return [...events, this.#finish([playerId], 'empty_hand')];
    }
    if (player.hand.length === 1) {
      if (uno === true) {
        player.saidUno = true;
        events.push({ type: 'uno_declared', playerId });
      } else {
        this.unoPendingId = playerId;
      }
    }
    return [...events, ...this.#applyEffect(card), this.#turnChanged()];
  }

  /** Dobiera jedną kartę. Jeśli nie da się jej zagrać, tura od razu przechodzi dalej. */
  drawCard(playerId) {
    const player = this.#requireTurn(playerId);
    if (this.drawnCardId !== null) {
      throw new GameError('already_drawn', 'Karta została już dobrana.');
    }

    this.#beginMove();
    const events = this.#giveCards(player, 1, 'draw');
    const [card] = events.at(-1).cards;

    if (!card) {
      this.emptyTurns += 1;
      if (this.emptyTurns >= this.players.length) {
        return [...events, this.#finishBlocked()];
      }
    } else {
      this.emptyTurns = 0;
      if (this.canPlay(card)) {
        this.drawnCardId = card.id;
        return events;
      }
    }
    this.#advance();
    return [...events, this.#turnChanged()];
  }

  pass(playerId) {
    this.#requireTurn(playerId);
    if (this.drawnCardId === null) {
      throw new GameError('must_draw_first', 'Najpierw dobierz kartę.');
    }
    this.#beginMove();
    this.#advance();
    return [{ type: 'player_passed', playerId }, this.#turnChanged()];
  }

  /** Spóźnione zgłoszenie UNO, już po zagraniu przedostatniej karty. */
  declareUno(playerId) {
    this.#requirePlaying();
    const player = this.#requirePlayer(playerId);
    if (this.unoPendingId !== playerId) {
      throw new GameError('uno_not_available', 'Nie możesz teraz zgłosić UNO.');
    }
    this.unoPendingId = null;
    player.saidUno = true;
    return [{ type: 'uno_declared', playerId }];
  }

  catchUno(catcherId, targetId) {
    this.#requirePlaying();
    this.#requirePlayer(catcherId);
    if (catcherId === targetId) {
      throw new GameError('cannot_catch_self', 'Nie możesz złapać siebie.');
    }
    if (targetId === null || this.unoPendingId !== targetId) {
      throw new GameError('nothing_to_catch', 'Za późno albo nie ma kogo złapać.');
    }
    this.unoPendingId = null;
    return [
      { type: 'uno_caught', playerId: targetId, catcherId },
      ...this.#giveCards(this.#requirePlayer(targetId), UNO_PENALTY, 'uno_penalty'),
    ];
  }

  /**
   * Gracz opuszcza partię na stałe. Jego karty trafiają na spód talii,
   * a gdy zostanie jedna osoba, wygrywa.
   */
  removePlayer(playerId) {
    this.#requirePlaying();
    const player = this.#requirePlayer(playerId);
    const index = this.players.indexOf(player);
    const wasCurrent = index === this.turnIndex;

    this.players.splice(index, 1);
    this.drawPile.unshift(...this.#shuffle(player.hand));
    this.emptyTurns = 0;
    if (this.unoPendingId === playerId) this.unoPendingId = null;

    const events = [{ type: 'cards_returned', playerId, count: player.hand.length }];
    if (wasCurrent) this.drawnCardId = null;
    // Po usunięciu następny gracz jest już pod tym samym indeksem,
    // chyba że gramy w przeciwnym kierunku.
    if (index < this.turnIndex || (wasCurrent && this.direction === -1)) this.turnIndex -= 1;
    this.turnIndex = (this.turnIndex + this.players.length) % this.players.length;

    if (this.players.length === 1) {
      return [...events, this.#finish([this.players[0].id], 'players_left')];
    }
    return wasCurrent ? [...events, this.#turnChanged()] : events;
  }

  /** Stan widziany przez gracza: własne karty, a o rywalach tylko ich liczba. */
  viewFor(playerId) {
    const viewer = this.#requirePlayer(playerId);
    const isMyTurn = this.phase === 'playing' && viewer === this.currentPlayer;
    const hasDrawn = isMyTurn && this.drawnCardId !== null;
    const candidates = hasDrawn
      ? viewer.hand.filter(({ id }) => id === this.drawnCardId)
      : viewer.hand;

    return {
      phase: this.phase,
      players: this.players.map(({ id, hand, saidUno }) => ({
        id, cardCount: hand.length, saidUno,
      })),
      currentPlayerId: this.phase === 'playing' ? this.currentPlayer.id : null,
      direction: this.direction,
      topCard: this.topCard,
      currentColor: this.currentColor,
      drawPileCount: this.drawPile.length,
      unoPendingId: this.unoPendingId,
      winnerIds: [...this.winnerIds],
      endReason: this.endReason,
      hand: [...viewer.hand],
      playableCardIds: isMyTurn
        ? candidates.filter((card) => this.canPlay(card)).map(({ id }) => id)
        : [],
      drawnCardId: hasDrawn ? this.drawnCardId : null,
      canDraw: isMyTurn && !hasDrawn,
      canPass: hasDrawn,
    };
  }

  #requirePlaying() {
    if (this.phase !== 'playing') {
      throw new GameError('game_finished', 'Gra już się skończyła.');
    }
  }

  #requirePlayer(playerId) {
    const player = this.players.find(({ id }) => id === playerId);
    if (!player) {
      throw new GameError('unknown_player', 'Nie bierzesz udziału w tej grze.');
    }
    return player;
  }

  #requireTurn(playerId) {
    this.#requirePlaying();
    const player = this.#requirePlayer(playerId);
    if (player !== this.currentPlayer) {
      throw new GameError('not_your_turn', 'Teraz nie twoja kolej.');
    }
    return player;
  }

  /** Każdy ruch w turze zamyka możliwość złapania poprzedniego gracza. */
  #beginMove() {
    this.unoPendingId = null;
    this.drawnCardId = null;
  }

  /** Wykonuje efekt karty i przesuwa turę. */
  #applyEffect(card) {
    if (card.value === 'reverse' && this.players.length > 2) {
      this.direction *= -1;
      this.#advance();
      return [{ type: 'direction_changed', direction: this.direction }];
    }

    this.#advance();
    const target = this.currentPlayer;
    const penalty = DRAW_PENALTIES[card.value];
    if (!penalty && card.value !== 'skip' && card.value !== 'reverse') return [];

    const events = penalty ? this.#giveCards(target, penalty, card.value) : [];
    this.#advance();
    return [...events, { type: 'turn_skipped', playerId: target.id }];
  }

  #advance() {
    const count = this.players.length;
    this.turnIndex = (this.turnIndex + this.direction + count) % count;
  }

  #turnChanged() {
    return { type: 'turn_changed', playerId: this.currentPlayer.id };
  }

  /**
   * Daje graczowi do count kart (mniej, gdy zabraknie ich w obu stosach).
   * Ostatnie zdarzenie to zawsze cards_drawn, także z count równym 0.
   */
  #giveCards(player, count, reason) {
    const events = [];
    const cards = [];
    while (cards.length < count) {
      if (this.drawPile.length === 0) {
        if (this.discardPile.length <= 1) break;
        this.#reshuffle();
        events.push({ type: 'pile_reshuffled', drawPileCount: this.drawPile.length });
      }
      cards.push(this.drawPile.pop());
    }
    if (cards.length > 0) {
      player.hand.push(...cards);
      player.saidUno = false;
    }
    events.push({ type: 'cards_drawn', playerId: player.id, count: cards.length, reason, cards });
    return events;
  }

  /** Kolor wybrany dla jokera jest tylko w currentColor, więc jokery wracają bez koloru. */
  #reshuffle() {
    const top = this.discardPile.pop();
    this.drawPile = this.#shuffle(this.discardPile);
    this.discardPile = [top];
  }

  #shuffle(cards) {
    const shuffled = [...cards];
    for (let i = shuffled.length - 1; i > 0; i -= 1) {
      const j = this.randomInt(i + 1);
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
  }

  #finish(winnerIds, reason) {
    this.phase = 'finished';
    this.winnerIds = winnerIds;
    this.endReason = reason;
    return { type: 'game_over', winnerIds: [...winnerIds], reason };
  }

  /** Nikt nie może ruszyć: wygrywa najmniejsza liczba kart, możliwy remis. */
  #finishBlocked() {
    const fewest = Math.min(...this.players.map(({ hand }) => hand.length));
    const winners = this.players.filter(({ hand }) => hand.length === fewest);
    return this.#finish(winners.map(({ id }) => id), 'blocked');
  }
}
