// Interfejs gry. Pokazuje stan z serwera i wysyła ruchy; sam nie zna zasad.

import {
  CARD_BACK_IMAGE, COLORS, COLOR_LABELS, COLOR_VALUES, WILD_VALUES,
  allCardFaces, cardImage, cardLabel,
} from './cards.js';
import { Animations } from './animations.js';
import { connect, linkedCode, roomLink, savedNick, savedTurnSignal } from './connection.js';
import { cardCount, describeEvent, describeResult, nickOf, secondsLeft } from './messages.js';
import { TurnSignal, shouldSignal } from './turn-signal.js';
import { UpdateQueue } from './update-queue.js';
import { WakeLock } from './wake-lock.js';

const LOG_LIMIT = 50;
const FEED_LINES = 2;
const MAX_OPPONENT_COLS = 5;
// Najwęższy widoczny pasek karty w ręce, w który da się trafić palcem.
const MIN_CARD_STEP = 36;
const CARD_GAP = 6;
const TOAST_MS = 4000;
const KICKED_TOAST_MS = 10_000;
const TIMER_REFRESH_MS = 200;
const URGENT_SECONDS = 10;
const VALUE_ORDER = [...COLOR_VALUES, ...WILD_VALUES];

const $ = (id) => document.getElementById(id);
const screens = ['loading', 'home', 'lobby', 'game', 'replaced'];

// Stan pokazany na ekranie. W trakcie animacji może być o krok za serwerem.
let state = null;
let online = false;
// Serwer odmawia połączenia, bo z tej sieci jest ich za dużo.
let limited = false;
let replaced = false;
// Ruch wysłany, czekamy na odpowiedź: blokuje podwójne kliknięcia.
let busy = false;
// UNO wciśnięte przed zagraniem przedostatniej karty.
let unoArmed = false;
// Joker czekający na wybór koloru.
let wildCardId = null;
// Koniec tury z pokazanego stanu według zegara tego urządzenia.
let turnEndsAt = null;
let toastTimer;
let preloadedImages = null;
// Czy otwarte pytanie ma jeszcze sens w aktualnym stanie.
let isQuestionValid = null;

const animations = new Animations($('animation-layer'));
const wakeLock = new WakeLock(navigator, document);
const turnSignal = new TurnSignal(window);
let turnSignalOn = savedTurnSignal.get();
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

const queue = new UpdateQueue({
  canAnimate: () => !document.hidden && !reducedMotion.matches,
  async animate(update) {
    const before = Animations.snapshot(state);
    showUpdates([update]);
    await animations.play(update.events, update.state, before);
  },
  show: showUpdates,
  stop: () => animations.stop(),
});

const connection = connect({
  onUpdate(update) {
    replaced = false;
    // Czas płynie od odebrania, a nie od pokazania stanu po animacji.
    queue.push({ ...update, receivedAt: Date.now() });
    render();
  },
  onOnline() {
    online = true;
    render();
  },
  onOffline(isLimited) {
    queue.flush();
    online = false;
    limited = isLimited;
    render();
  },
  onSeatLost(error) {
    queue.clear();
    state = null;
    showToast(error.message);
  },
  onKicked() {
    leaveScreen();
    showToast('Host usunął cię z pokoju.', KICKED_TOAST_MS);
    render();
  },
  onReplaced() {
    queue.clear();
    replaced = true;
    render();
  },
});

// --- Pomocnicze ---------------------------------------------------------

function showUpdates(updates) {
  if (turnSignalOn && shouldSignal(state, updates.map((update) => update.state))) turnSignal.play();
  for (const update of updates) {
    state = update.state;
    turnEndsAt = state.turnRemainingMs === null ? null : update.receivedAt + state.turnRemainingMs;
    logEvents(update.events);
  }
  render();
  preloadImages();
}

/** Wczytuje karty zawczasu, żeby w locie nie były puste. */
function preloadImages() {
  preloadedImages ??= allCardFaces().map((card) => {
    const image = new Image();
    image.src = cardImage(card);
    return image;
  });
}

/** Zapomina pokój po stronie interfejsu: wracamy na ekran startowy. */
function leaveScreen() {
  queue.clear();
  state = null;
  clearMessages();
  $('code').value = '';
}

function showToast(message, duration = TOAST_MS) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, duration);
}

/** Wykonuje akcję i pokazuje ewentualny błąd. */
async function attempt(action) {
  try {
    await action();
  } catch (error) {
    // Ruch wysłany tuż przed usunięciem z pokoju: ważniejszy jest komunikat o usunięciu.
    if (error.code === 'not_in_room' && !state) return;
    if (!error.code) console.error(error);
    showToast(error.code ? error.message : 'Coś poszło nie tak.');
  }
}

/** Jak attempt, ale kolejne ruchy czekają na odpowiedź serwera. */
async function attemptMove(action) {
  if (busy) return;
  busy = true;
  // Gracz nie czeka na koniec animacji, żeby zobaczyć skutek swojego ruchu.
  animations.stop();
  render();
  await attempt(action);
  busy = false;
  render();
}

/**
 * Pytanie w oknie. Zwraca wartość wybranej opcji albo null po anulowaniu.
 * Okno samo się zamyka, gdy isValid() przestaje być prawdą.
 */
function ask({ title, text, options, isValid }) {
  const dialog = $('ask-dialog');
  $('ask-title').textContent = title;
  $('ask-text').textContent = text;
  return new Promise((resolve) => {
    let answer = null;
    const buttons = [...options, { label: 'Anuluj', value: null, className: 'quiet' }];
    $('ask-options').replaceChildren(...buttons.map(({ label, value, className = '' }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = className;
      button.textContent = label;
      button.addEventListener('click', () => {
        answer = value;
        dialog.close();
      });
      return button;
    }));
    dialog.addEventListener('close', () => {
      isQuestionValid = null;
      resolve(answer);
    }, { once: true });
    isQuestionValid = isValid;
    dialog.showModal();
  });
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

function textItem(text) {
  const item = document.createElement('li');
  item.textContent = text;
  return item;
}

function clearMessages() {
  $('log').replaceChildren();
  $('feed').replaceChildren();
}

/** Dopisuje zdarzenia do paska pod stołem i do pełnego przebiegu. */
function logEvents(events) {
  if (events.some(({ type }) => type === 'game_started')) clearMessages();
  for (const event of events) {
    const text = describeEvent(event, state);
    if (!text) continue;
    $('log').prepend(textItem(text));
    $('feed').append(textItem(text));
  }
  while ($('log').children.length > LOG_LIMIT) $('log').lastChild.remove();
  while ($('feed').children.length > FEED_LINES) $('feed').firstChild.remove();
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
  $('offline').hidden = online || replaced || (screen === 'loading' && !limited);
  $('offline').textContent = limited
    ? 'Za dużo połączeń z tej sieci. Próbuję dalej…'
    : 'Brak połączenia. Łączę ponownie…';
  if (screen === 'lobby') renderLobby();
  if (screen === 'game') renderGame();
  wakeLock.update(screen === 'game' && state.phase === 'playing');
  renderPlayersDialog(screen);
  closeStaleDialogs(screen);
}

const isHost = () => state !== null && state.hostId === state.playerId;

/** Wiersz: nick, dopisek i przycisk usuwania, który widzi tylko host. */
function playerListItem() {
  const item = document.createElement('li');
  const note = document.createElement('span');
  const kick = document.createElement('button');
  note.className = 'player-note';
  kick.type = 'button';
  kick.className = 'kick danger';
  kick.textContent = 'Usuń';
  kick.addEventListener('click', () => kickPlayer(item.dataset.key));
  item.append(document.createElement('span'), note, kick);
  return item;
}

function updatePlayerItem(item, { id, nick }, note) {
  const [name, noteElement, kick] = item.children;
  name.textContent = nick;
  noteElement.textContent = note;
  // W wynikach mogą być osoby, których nie ma już w pokoju.
  kick.hidden = !isHost() || id === state.playerId || !state.players.some((player) => player.id === id);
  kick.disabled = !online || busy;
  kick.setAttribute('aria-label', `Usuń gracza: ${nick}`);
}

function renderRoomPlayers(container) {
  syncChildren(container, state.players, playerListItem, (item, player) => {
    updatePlayerItem(item, player, [
      player.id === state.playerId && 'ty',
      player.id === state.hostId && 'host',
      !player.connected && 'brak połączenia',
    ].filter(Boolean).join(' · '));
  });
}

function renderPlayersDialog(screen) {
  $('show-players').hidden = screen !== 'game' || !isHost();
  if ($('players-dialog').open && !$('show-players').hidden) renderRoomPlayers($('players-list'));
}

function renderTurnSignal() {
  $('turn-signal').setAttribute('aria-pressed', String(turnSignalOn));
  $('turn-signal').title = `Sygnał tury: ${turnSignalOn ? 'włączony' : 'wyłączony'}`;
}

function renderLobby() {
  $('lobby-code').textContent = state.code;
  $('room-link').value = roomLink(state.code);
  $('lobby-count').textContent = state.players.length;
  renderRoomPlayers($('lobby-players'));

  const enough = state.players.length >= 2;
  $('start').hidden = !isHost();
  $('start').disabled = !online || busy || !enough;
  $('lobby-hint').textContent = !enough
    ? 'Potrzeba co najmniej 2 graczy.'
    : isHost() ? 'Możesz zaczynać.' : `Grę rozpocznie ${nickOf(state, state.hostId)}.`;
}

function canArmUno() {
  const { game } = state;
  return game.hand.length === 2 && game.playableCardIds.length > 0;
}

function renderGame() {
  const { game, playerId } = state;
  const { topCard, currentColor, direction } = game;
  const canAct = online && !busy && !queue.isBehind;
  const finished = state.phase === 'finished';
  const myTurn = game.currentPlayerId === playerId;

  $('game-code').textContent = state.code;
  renderOpponents();

  $('top-card').src = cardImage(topCard);
  $('top-card').alt = `Na stosie: ${cardLabel(topCard)}`;
  $('discard').style.setProperty('--current-color', `var(--${currentColor})`);
  $('color').textContent = COLOR_LABELS[currentColor];
  $('color').dataset.color = currentColor;
  $('direction').classList.toggle('reversed', direction === -1);
  $('direction').setAttribute('aria-label',
    `Kierunek gry: ${direction === 1 ? 'zgodnie z ruchem wskazówek zegara' : 'przeciwnie do ruchu wskazówek zegara'}`);
  $('pile-count').textContent = game.drawPileCount;

  $('turn').textContent = turnText();
  $('turn-bar').classList.toggle('my-turn', myTurn);
  renderTimer();

  $('draw').disabled = !canAct || !game.canDraw;
  $('draw-pile').disabled = $('draw').disabled;
  $('pass').disabled = !canAct || !game.canPass;
  renderUno(canAct);
  renderHand(canAct, myTurn);
  renderResult(finished);
}

/** Tylko odliczanie. Nie rusza tekstu tury, żeby czytnik ekranu go nie powtarzał. */
function renderTimer() {
  const running = online && turnEndsAt !== null;
  $('turn-timer').hidden = !running;
  if (!running) return;
  const seconds = secondsLeft(turnEndsAt - Date.now());
  const text = `${seconds} s`;
  if ($('turn-timer').textContent !== text) $('turn-timer').textContent = text;
  $('turn-timer').classList.toggle('urgent', seconds <= URGENT_SECONDS);
}

function turnText() {
  const { game, players, playerId, phase } = state;
  if (phase === 'finished') return 'Koniec partii';
  if (game.currentPlayerId === playerId) {
    if (game.canPass) return 'Zagraj dobraną kartę albo pasuj';
    return game.playableCardIds.length > 0 ? 'Twoja kolej!' : 'Twoja kolej: dobierz kartę';
  }
  const nick = nickOf(state, game.currentPlayerId);
  const current = players.find(({ id }) => id === game.currentPlayerId);
  return current?.connected ? `Kolej: ${nick}` : `Czekamy na powrót: ${nick}`;
}

function createOpponent() {
  const item = document.createElement('li');
  item.className = 'opponent';
  const card = document.createElement('span');
  const image = document.createElement('img');
  card.className = 'card';
  image.src = CARD_BACK_IMAGE;
  image.alt = '';
  card.append(image);
  item.append(card, ...['count', 'name', 'badge'].map((part) => {
    const element = document.createElement('span');
    element.className = `opponent-${part}`;
    return element;
  }));
  return item;
}

function renderOpponents() {
  const { players, currentPlayerId, unoPendingId } = state.game;
  const myIndex = players.findIndex(({ id }) => id === state.playerId);
  // W kolejności gry, zaczynając od gracza siedzącego za mną. Czytani od lewej
  // do prawej siedzą zgodnie z ruchem wskazówek zegara, jak strzałki na stole.
  const opponents = [...players.slice(myIndex + 1), ...players.slice(0, myIndex)];
  const rows = Math.ceil(opponents.length / MAX_OPPONENT_COLS);
  $('opponents').style.setProperty('--opponent-cols', Math.ceil(opponents.length / rows) || 1);

  syncChildren($('opponents'), opponents, createOpponent, (item, { id, nick, cardCount: count, saidUno }) => {
    const [, countElement, name, badge] = item.children;
    const away = !state.players.find((player) => player.id === id)?.connected;
    countElement.textContent = count;
    countElement.setAttribute('aria-label', cardCount(count));
    name.textContent = nick;
    name.title = nick;

    const [text, kind] = id === unoPendingId ? ['bez UNO', 'no-uno']
      : saidUno ? ['UNO!', 'uno']
        : away ? ['offline', 'away'] : ['', ''];
    badge.textContent = text;
    badge.hidden = !text;
    badge.className = `opponent-badge ${kind}`;
    item.classList.toggle('current', id === currentPlayerId);
    item.classList.toggle('away', away);
  });
}

function renderUno(canAct) {
  const { unoPendingId } = state.game;
  const isLate = unoPendingId === state.playerId;
  if (!canArmUno()) unoArmed = false;
  $('uno').disabled = !canAct || !(isLate || canArmUno());
  $('uno').setAttribute('aria-pressed', String(unoArmed));
  $('uno').textContent = unoArmed ? 'UNO ✓' : 'UNO!';

  const canCatch = unoPendingId !== null && !isLate;
  $('catch').hidden = !canCatch;
  $('catch').disabled = !online;
  if (canCatch) $('catch').textContent = `Złap: ${nickOf(state, unoPendingId)} bez UNO!`;
}

function renderHand(canAct, myTurn) {
  const { hand, playableCardIds, drawnCardId } = state.game;
  const colorRank = ({ color }) => (color ? COLORS.indexOf(color) : COLORS.length);
  const sorted = [...hand].sort((a, b) =>
    colorRank(a) - colorRank(b)
    || VALUE_ORDER.indexOf(a.value) - VALUE_ORDER.indexOf(b.value)
    || a.id - b.id);

  $('hand').classList.toggle('my-turn', myTurn);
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
  layoutHand();
}

/** Dobiera nakładanie się kart i liczbę rzędów do szerokości ekranu. */
function layoutHand() {
  const count = $('hand').children.length;
  const width = $('hand').clientWidth;
  if (!count || !width) return;
  const cardWidth = parseFloat(getComputedStyle($('hand')).getPropertyValue('--card-w'));
  const maxCols = Math.max(1, Math.floor((width - cardWidth) / MIN_CARD_STEP) + 1);
  const rows = Math.ceil(count / maxCols);
  const cols = Math.ceil(count / rows);
  const fullStep = cardWidth + CARD_GAP;
  const step = cols > 1 ? Math.min(fullStep, (width - cardWidth) / (cols - 1)) : fullStep;
  $('hand').classList.toggle('many-rows', rows > 2);
  $('hand').style.setProperty('--cols', cols);
  $('hand').style.setProperty('--step', `${step}px`);
}

function renderResult(finished) {
  $('result').hidden = !finished;
  if (!finished) return;
  const { title, reason } = describeResult(state);
  const enough = state.players.length >= 2;
  $('result-title').textContent = title;
  $('result-reason').textContent = reason;
  const standings = [...state.game.players].sort((a, b) => a.cardCount - b.cardCount);
  syncChildren($('standings'), standings, playerListItem, (item, { id, nick, cardCount: count }) => {
    updatePlayerItem(item, { id, nick: id === state.playerId ? `${nick} (ty)` : nick }, cardCount(count));
    item.classList.toggle('standings-winner', state.game.winnerIds.includes(id));
  });
  $('again').hidden = !isHost();
  $('again').disabled = !online || busy || !enough;
  $('again-hint').textContent = !enough
    ? `W pokoju nie ma innych graczy. Kod pokoju: ${state.code}`
    : isHost() ? '' : `Kolejną partię rozpocznie ${nickOf(state, state.hostId)}.`;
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

/** Pyta o rozłączonych, zanim zacznie partię. */
async function startGame() {
  const absent = state.players.filter(({ connected }) => !connected);
  let skipIds = [];
  if (absent.length > 0) {
    skipIds = await ask({
      title: absent.length === 1 ? 'Pominąć nieobecną osobę?' : 'Pominąć nieobecne osoby?',
      text: `Brak połączenia: ${absent.map(({ nick }) => nick).join(', ')}. `
        + 'Po pominięciu miejsce w pokoju przepada. Bez pominięcia serwer będzie dobierał i pasował za nieobecnych.',
      options: [
        { label: 'Pomiń i zagraj', value: absent.map(({ id }) => id), className: 'primary' },
        { label: 'Zagraj ze wszystkimi', value: [] },
      ],
      isValid: () => isHost() && state.phase !== 'playing',
    });
  }
  if (skipIds) await attemptMove(() => connection.request('game:start', { skipIds }));
}

async function kickPlayer(targetId) {
  const confirmed = await ask({
    title: `Usunąć gracza ${nickOf(state, targetId)}?`,
    text: state.phase === 'playing'
      ? 'Karty tej osoby wrócą do talii, a do tej partii nie będzie mogła wrócić.'
      : 'Ta osoba straci miejsce, ale z kodem pokoju może dołączyć ponownie.',
    options: [{ label: 'Usuń', value: true, className: 'danger' }],
    isValid: () => isHost() && state.players.some(({ id }) => id === targetId),
  });
  if (confirmed) await attemptMove(() => connection.request('room:kick', { targetId }));
}

function closeStaleDialogs(screen) {
  const stillPlayable = online && !replaced && state?.game?.playableCardIds.includes(wildCardId);
  if ($('color-dialog').open && !stillPlayable) $('color-dialog').close();
  if ($('log-dialog').open && screen !== 'game') $('log-dialog').close();
  if ($('players-dialog').open && $('show-players').hidden) $('players-dialog').close();
  if ($('ask-dialog').open && (replaced || !state || !isQuestionValid?.())) $('ask-dialog').close();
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

async function shareLink() {
  try {
    await navigator.share({ title: 'UNO', text: 'Zagraj ze mną w UNO!', url: $('room-link').value });
  } catch (error) {
    // Zamknięcie okna udostępniania to nie błąd.
    if (error.name !== 'AbortError') await copyLink();
  }
}

async function leaveRoom() {
  if (state.phase === 'playing' && !confirm('Wyjść z gry? Nie będzie można do niej wrócić.')) return;
  await attemptMove(async () => {
    await connection.leave();
    leaveScreen();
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
$('share-link').hidden = !navigator.share;
$('share-link').addEventListener('click', shareLink);
$('show-log').addEventListener('click', () => $('log-dialog').showModal());
$('log-close').addEventListener('click', () => $('log-dialog').close());
$('show-players').addEventListener('click', () => {
  $('players-dialog').showModal();
  render();
});
$('players-close').addEventListener('click', () => $('players-dialog').close());
$('turn-signal').addEventListener('click', () => {
  turnSignalOn = !turnSignalOn;
  savedTurnSignal.set(turnSignalOn);
  renderTurnSignal();
  showToast(turnSignalOn ? 'Sygnał tury włączony.' : 'Sygnał tury wyłączony.');
});
$('start').addEventListener('click', startGame);
$('again').addEventListener('click', startGame);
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

document.addEventListener('visibilitychange', () => {
  if (document.hidden) queue.flush();
});
for (const type of ['click', 'touchend', 'keydown']) {
  // Przy każdym dotknięciu, bo dźwięk bywa potem znowu wstrzymywany.
  document.addEventListener(type, () => turnSignal.unlock(), { capture: true, passive: true });
}
setInterval(renderTimer, TIMER_REFRESH_MS);
new ResizeObserver(layoutHand).observe($('hand-area'));
renderTurnSignal();
$('nick').value = savedNick.get();
$('code').value = linkedCode();
render();
