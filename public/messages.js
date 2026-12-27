// Zamienia zdarzenia z serwera na krótkie komunikaty po polsku.

import { COLOR_LABELS, cardLabel } from './cards.js';

/** Polska odmiana: 1 karta, 2 karty, 5 kart. */
export function cardCount(count) {
  const tens = count % 100;
  const ones = count % 10;
  if (count === 1) return '1 karta';
  if (ones >= 2 && ones <= 4 && (tens < 12 || tens > 14)) return `${count} karty`;
  return `${count} kart`;
}

/** Pozostały czas tury; ostatnia sekunda to „1 s”, a po niej „0 s”. */
export function secondsLeft(ms) {
  return Math.max(0, Math.ceil(ms / 1000));
}

export function nickOf(state, playerId) {
  const player = [...state.players, ...(state.game?.players ?? [])]
    .find(({ id }) => id === playerId);
  return player?.nick ?? '?';
}

function drawText({ count, cards }) {
  if (count === 0) return 'nie ma czego dobrać';
  if (cards) return `dobrane: ${cards.map(cardLabel).join(', ')}`;
  return `+${cardCount(count)}`;
}

/** Tekst zdarzenia albo null, gdy nie trzeba o nim pisać. */
export function describeEvent(event, state) {
  const nameOf = (id) => (id === state.playerId ? 'Ty' : nickOf(state, id));
  // Osoby, która wyszła, nie ma już w stanie, więc nick jest w zdarzeniu.
  const who = event.nick ?? nameOf(event.playerId);

  switch (event.type) {
    case 'player_joined': return `${who}: wejście do pokoju`;
    case 'player_left': return `${who}: wyjście z pokoju`;
    case 'player_kicked': return `${who}: usunięcie przez hosta`;
    case 'player_skipped': return `${who}: nowa partia bez tej osoby`;
    case 'player_disconnected': return `${who}: utrata połączenia`;
    case 'player_reconnected': return `${who}: powrót do gry`;
    case 'host_changed': return `${who}: nowy host`;
    case 'game_started': return 'Nowa partia!';
    case 'first_card': return `Pierwsza karta: ${cardLabel(event.card)}`;
    case 'card_played': return `${who}: ${cardLabel(event.card)}`;
    case 'color_chosen': return `${who}: wybrany kolor ${COLOR_LABELS[event.color].toLowerCase()}`;
    case 'cards_drawn': return `${who}: ${drawText(event)}`;
    case 'turn_skipped': return `${who}: strata kolejki`;
    case 'direction_changed': return 'Zmiana kierunku gry';
    case 'player_passed': return `${who}: pas`;
    case 'turn_timed_out': return event.reason === 'idle'
      ? `${who}: koniec czasu, serwer kończy turę`
      : `${who}: brak połączenia, serwer kończy turę`;
    case 'uno_declared': return `${who}: UNO!`;
    case 'uno_caught': return `${who}: brak UNO, kara! (${nameOf(event.catcherId)} – złapanie)`;
    case 'pile_reshuffled': return 'Talia przetasowana';
    default: return null;
  }
}

/** Podsumowanie zakończonej partii. */
export function describeResult(state) {
  const { winnerIds, endReason } = state.game;
  const iWon = winnerIds.includes(state.playerId);
  const names = winnerIds.map((id) => nickOf(state, id)).join(', ');
  const title = winnerIds.length > 1 ? `Remis: ${names}` : iWon ? 'Wygrywasz!' : `Wygrywa ${names}`;
  const reasons = {
    empty_hand: '',
    blocked: 'Nikt nie mógł zagrać ani dobrać. Liczy się najmniejsza liczba kart.',
    players_left: 'Pozostali gracze wyszli.',
  };
  return { title, reason: reasons[endReason] ?? '' };
}
