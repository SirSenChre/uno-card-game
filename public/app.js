// Interfejs gry. Pokazuje stan z serwera i wysyła ruchy; sam nie zna zasad.

import {
  COLORS, COLOR_LABELS, COLOR_VALUES, WILD_VALUES, cardImage, cardLabel,
} from './cards.js';
import { connect, linkedCode, roomLink, savedNick } from './connection.js';
import { cardCount, describeEvent, describeResult, nickOf } from './messages.js';

const LOG_LIMIT = 30;
const TOAST_MS = 4000;
const VALUE_ORDER = [...COLOR_VALUES, ...WILD_VALUES];

const $ = (id) => document.getElementById(id);
const screens = ['loading', 'home', 'lobby', 'game', 'replaced'];

let state = null;
let online = false;
let replaced = false;
// Ruch wysłany, czekamy na odpowiedź: blokuje podwójne kliknięcia.
let busy = false;
// UNO wciśnięte przed zagraniem przedostatniej karty.
let unoArmed = false;
// Joker czekający na wybór koloru.
let wildCardId = null;
let toastTimer;

const connection = connect({
  onUpdate(update) {
    state = update.state;
    replaced = false;
    logEvents(update.events);
    render();
  },
  onOnline() {
    online = true;
    render();
  },
  onOffline() {
    online = false;
    render();
  },
  onSeatLost(error) {
    state = null;
    showToast(error.message);
  },
  onReplaced() {
    replaced = true;
    render();
  },
});

// --- Pomocnicze ---------------------------------------------------------

function showToast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, TOAST_MS);
}

/** Wykonuje akcję i pokazuje ewentualny błąd. */
async function attempt(action) {
  try {
    await action();
  } catch (error) {
    if (!error.code) console.error(error);
    showToast(error.code ? error.message : 'Coś poszło nie tak.');
  }
}

/** Jak attempt, ale kolejne ruchy czekają na odpowiedź serwera. */
async function attemptMove(action) {
  if (busy) return;
  busy = true;
  render();
  await attempt(action);
  busy = false;
  render();
}

/**
 * Dopasowuje dzieci kontenera do listy, zachowując istniejące elementy.
 * Dzięki temu aktualizacja w trakcie dotknięcia nie gubi kliknięcia.
 */
function syncChildren(container, items, create, update) {
  const existing = new Map([...container.children].map((element) => [element.dataset.key, element]));
  items.forEach((item, index) => {
    const key = String(item.id);
    let element = existing.get(key);
    existing.delete(key);
    if (!element) {
      element = create(item);
      element.dataset.key = key;
    }
    update(element, item);
    if (container.children[index] !== element) {
      container.insertBefore(element, container.children[index] ?? null);
    }
  });
  for (const element of existing.values()) element.remove();
}

function logEvents(events) {
  // Nowa partia zaczyna przebieg od początku.
  if (events.some(({ type }) => type === 'game_started')) $('log').replaceChildren();
  for (const event of events) {
    const text = describeEvent(event, state);
    if (!text) continue;
    const item = document.createElement('li');
    item.textContent = text;
    $('log').prepend(item);
  }
  while ($('log').children.length > LOG_LIMIT) $('log').lastChild.remove();
}

// --- Rysowanie ----------------------------------------------------------

function currentScreen() {
  if (replaced) return 'replaced';
  if (state) return state.phase === 'lobby' ? 'lobby' : 'game';
  return online ? 'home' : 'loading';
}

function render() {
  const screen = currentScreen();
  for (const name of screens) $(`screen-${name}`).hidden = name !== screen;
  $('offline').hidden = online || replaced || screen === 'loading';
  if (screen === 'lobby') renderLobby();
  if (screen === 'game') renderGame();
  closeStaleColorDialog();
}

function playerListItem() {
  return document.createElement('li');
}

function renderLobby() {
  const isHost = state.hostId === state.playerId;
  $('lobby-code').textContent = state.code;
  $('room-link').value = roomLink(state.code);
  $('lobby-count').textContent = state.players.length;
  syncChildren($('lobby-players'), state.players, playerListItem, (item, player) => {
    const notes = [
      player.id === state.playerId && 'ty',
      player.id === state.hostId && 'host',
      !player.connected && 'brak połączenia',
    ].filter(Boolean);
    item.textContent = notes.length ? `${player.nick} (${notes.join(', ')})` : player.nick;
  });

  const enough = state.players.length >= 2;
  $('start').hidden = !isHost;
  $('start').disabled = !online || busy || !enough;
  $('lobby-hint').textContent = !enough
    ? 'Potrzeba co najmniej 2 graczy.'
    : isHost ? 'Możesz zaczynać.' : `Grę rozpocznie ${nickOf(state, state.hostId)}.`;
}

function canArmUno() {
  const { game } = state;
  return game.hand.length === 2 && game.playableCardIds.length > 0;
}

function renderGame() {
  const { game, playerId } = state;
  const canAct = online && !busy;
  const finished = state.phase === 'finished';
  const myTurn = game.currentPlayerId === playerId;

  renderOpponents();

  $('top-card').src = cardImage(game.topCard);
  $('top-card').alt = `Na stosie: ${cardLabel(game.topCard)}`;
  $('color').textContent = COLOR_LABELS[game.currentColor];
  $('color').dataset.color = game.currentColor;
  $('direction').textContent = game.direction === 1 ? '→' : '←';
  $('direction').setAttribute('aria-label', game.direction === 1 ? 'w prawo' : 'w lewo');
  $('pile-count').textContent = game.drawPileCount;

  $('turn').hidden = finished;
  $('turn').classList.toggle('my-turn', myTurn);
  $('turn').textContent = !myTurn
    ? `Kolej: ${nickOf(state, game.currentPlayerId)}`
    : game.canPass ? 'Zagraj dobraną kartę albo pasuj' : 'Twoja kolej!';

  $('draw').disabled = !canAct || !game.canDraw;
  $('draw-pile').disabled = $('draw').disabled;
  $('pass').disabled = !canAct || !game.canPass;
  renderUno(canAct);
  renderHand(canAct);
  renderResult(finished);
}

function renderOpponents() {
  const { players, currentPlayerId, unoPendingId } = state.game;
  const myIndex = players.findIndex(({ id }) => id === state.playerId);
  // W kolejności gry, zaczynając od gracza siedzącego za mną.
  const opponents = [...players.slice(myIndex + 1), ...players.slice(0, myIndex)];

  syncChildren($('opponents'), opponents, () => {
    const item = document.createElement('li');
    item.append(document.createElement('strong'), document.createElement('span'));
    return item;
  }, (item, { id, nick, cardCount: count, saidUno }) => {
    const seat = state.players.find((player) => player.id === id);
    const [name, info] = item.children;
    name.textContent = nick;
    info.textContent = [
      cardCount(count),
      saidUno && 'UNO!',
      id === unoPendingId && 'bez UNO',
      !seat && 'poza pokojem',
      seat && !seat.connected && 'brak połączenia',
    ].filter(Boolean).join(' · ');
    item.classList.toggle('current', id === currentPlayerId);
  });
}

function renderUno(canAct) {
  const { unoPendingId } = state.game;
  const isLate = unoPendingId === state.playerId;
  if (!canArmUno()) unoArmed = false;
  $('uno').disabled = !canAct || !(isLate || canArmUno());
  $('uno').setAttribute('aria-pressed', String(unoArmed));

  const canCatch = unoPendingId !== null && !isLate;
  $('catch').hidden = !canCatch;
  $('catch').disabled = !online;
  if (canCatch) $('catch').textContent = `Złap: ${nickOf(state, unoPendingId)} bez UNO!`;
}

function renderHand(canAct) {
  const { hand, playableCardIds, drawnCardId } = state.game;
  const colorRank = ({ color }) => (color ? COLORS.indexOf(color) : COLORS.length);
  const sorted = hand.toSorted((a, b) =>
    colorRank(a) - colorRank(b)
    || VALUE_ORDER.indexOf(a.value) - VALUE_ORDER.indexOf(b.value)
    || a.id - b.id);

  $('hand-count').textContent = hand.length;
  syncChildren($('hand'), sorted, (card) => {
    const button = document.createElement('button');
    const image = document.createElement('img');
    button.type = 'button';
    button.className = 'card';
    image.src = cardImage(card);
    image.alt = cardLabel(card);
    button.append(image);
    button.addEventListener('click', () => chooseCard(card));
    return button;
  }, (button, { id }) => {
    const playable = playableCardIds.includes(id);
    button.disabled = !canAct || !playable;
    button.classList.toggle('playable', playable);
    button.classList.toggle('drawn', id === drawnCardId);
  });
}

function renderResult(finished) {
  $('result').hidden = !finished;
  if (!finished) return;
  const { title, reason } = describeResult(state);
  const isHost = state.hostId === state.playerId;
  const enough = state.players.length >= 2;
  $('result-title').textContent = title;
  $('result-reason').textContent = reason;
  $('again').hidden = !isHost;
  $('again').disabled = !online || busy || !enough;
  $('again-hint').textContent = !enough
    ? `W pokoju nie ma innych graczy. Kod pokoju: ${state.code}`
    : isHost ? '' : `Kolejną partię rozpocznie ${nickOf(state, state.hostId)}.`;
}

// --- Akcje --------------------------------------------------------------

function chooseCard(card) {
  if (WILD_VALUES.includes(card.value)) {
    wildCardId = card.id;
    $('color-dialog').showModal();
  } else {
    playCard(card.id);
  }
}

function playCard(cardId, color) {
  attemptMove(() => connection.request('game:play', { cardId, color, uno: unoArmed }));
}

function closeStaleColorDialog() {
  const stillPlayable = online && !replaced && state?.game?.playableCardIds.includes(wildCardId);
  if ($('color-dialog').open && !stillPlayable) $('color-dialog').close();
}

function readNick() {
  const nick = $('nick').value.trim();
  savedNick.set(nick);
  return nick;
}

async function copyLink() {
  const field = $('room-link');
  try {
    await navigator.clipboard.writeText(field.value);
    showToast('Link skopiowany.');
  } catch {
    // Schowek działa tylko przez HTTPS lub localhost: zaznaczamy link do ręcznego skopiowania.
    field.focus();
    field.select();
    showToast('Zaznaczono link. Skopiuj go ręcznie.');
  }
}

async function leaveRoom() {
  if (state.phase === 'playing' && !confirm('Wyjść z gry? Nie będzie można do niej wrócić.')) return;
  await attemptMove(async () => {
    await connection.leave();
    state = null;
    $('log').replaceChildren();
    $('code').value = '';
  });
}

$('join-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const code = $('code').value.trim();
  if (!code) {
    showToast('Wpisz kod pokoju.');
    $('code').focus();
    return;
  }
  attemptMove(() => connection.join(code, readNick()));
});
$('create').addEventListener('click', () => {
  if ($('nick').reportValidity()) attemptMove(() => connection.create(readNick()));
});
$('copy-link').addEventListener('click', copyLink);
$('start').addEventListener('click', () => attemptMove(() => connection.request('game:start')));
$('again').addEventListener('click', () => attemptMove(() => connection.request('game:start')));
$('draw').addEventListener('click', () => attemptMove(() => connection.request('game:draw')));
$('draw-pile').addEventListener('click', () => attemptMove(() => connection.request('game:draw')));
$('pass').addEventListener('click', () => attemptMove(() => connection.request('game:pass')));
$('uno').addEventListener('click', () => {
  if (state.game.unoPendingId === state.playerId) {
    attempt(() => connection.request('game:uno'));
  } else {
    unoArmed = !unoArmed;
    render();
  }
});
$('catch').addEventListener('click', () => {
  attempt(() => connection.request('game:catch', { targetId: state.game.unoPendingId }));
});
$('take-back').addEventListener('click', () => {
  replaced = false;
  connection.reconnect();
  render();
});
$('color-cancel').addEventListener('click', () => $('color-dialog').close());
for (const button of document.querySelectorAll('.leave')) {
  button.addEventListener('click', leaveRoom);
}
for (const color of COLORS) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = COLOR_LABELS[color];
  button.dataset.color = color;
  button.addEventListener('click', () => {
    $('color-dialog').close();
    playCard(wildCardId, color);
  });
  $('color-options').append(button);
}

$('nick').value = savedNick.get();
$('code').value = linkedCode();
render();
