import { createDeck, startGame } from '../game.js';

/** Powtarzalny generator (mulberry32) o interfejsie randomInt(max). */
export function seededRandomInt(seed) {
  let state = seed;
  return (max) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * max);
  };
}

/**
 * Gra z ustawionymi rękami; zaczyna gracz 'a'. Karty zapisujemy jako
 * 'red 5' lub 'wild'. Bez podanej talii trafiają do niej wszystkie pozostałe.
 * Ostatni element draw to wierzch talii, ostatni element discard to wierzch stosu.
 */
export function setupGame({ hands, discard = ['red 5'], color, draw }) {
  const ids = Object.keys(hands);
  const { game } = startGame(ids, { randomInt: seededRandomInt(1) });
  const deck = createDeck();

  const take = (name) => {
    const index = deck.findIndex((card) => cardName(card) === name);
    if (index < 0) throw new Error(`Brak karty w talii: ${name}`);
    return deck.splice(index, 1)[0];
  };

  game.players.forEach((player) => { player.hand = hands[player.id].map(take); });
  game.discardPile = discard.map(take);
  game.drawPile = draw ? draw.map(take) : deck;
  game.currentColor = color ?? game.topCard.color;
  game.turnIndex = 0;
  return game;
}

export function cardName({ color, value }) {
  return color ? `${color} ${value}` : value;
}

export function handOf(game, playerId) {
  return game.players.find(({ id }) => id === playerId).hand;
}

export function cardId(game, playerId, name) {
  const card = handOf(game, playerId).find((candidate) => cardName(candidate) === name);
  if (!card) throw new Error(`Gracz ${playerId} nie ma karty ${name}`);
  return card.id;
}

export function play(game, playerId, name, options) {
  return game.playCard(playerId, cardId(game, playerId, name), options);
}

export function types(events) {
  return events.map(({ type }) => type);
}
