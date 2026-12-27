// Animacje kart: rozdawanie, zagrywanie, dobieranie i układanie ręki.
//
// Stan jest już narysowany, zanim ruszy animacja. Lecące karty to kopie
// w osobnej warstwie, a karty docelowe są do lądowania zasłonięte animacją
// opacity. Przerwanie w dowolnej chwili zostawia więc poprawny ekran.

import { CARD_BACK_IMAGE, cardImage } from './cards.js';

const PLAY_MS = 320;
const DRAW_MS = 300;
const DRAW_STAGGER_MS = 90;
const FIRST_CARD_MS = 380;
const HAND_MS = 260;
const RESULT_MS = 200;
const DEAL_MS = 280;
// Całe rozdanie trwa podobnie długo dla 2 i dla 10 graczy.
const DEAL_SPREAD_MS = 850;
const DEAL_MAX_STAGGER_MS = 60;

const EASING = 'cubic-bezier(0.4, 0.15, 0.3, 1)';
// Na tyle długo, żeby karta nie pojawiła się przed lądowaniem.
const HOLD_MS = 60_000;

const drawPile = () => document.getElementById('draw-pile');
const discard = () => document.getElementById('discard');
const result = () => document.getElementById('result');
const handCards = () => [...document.getElementById('hand').children];
const handCard = (id) => handCards().find(({ dataset }) => dataset.key === String(id));

function opponentCard(playerId) {
  return [...document.getElementById('opponents').children]
    .find(({ dataset }) => dataset.key === playerId)?.querySelector('.card');
}

function face(src, className) {
  const element = document.createElement('div');
  const image = document.createElement('img');
  element.className = `card ${className}`;
  image.src = src;
  image.alt = '';
  element.append(image);
  return element;
}

/** Karta z przodem i rewersem, gotowa do przesuwania i obracania. */
function createFlyer(card) {
  const flyer = document.createElement('div');
  const turner = document.createElement('div');
  flyer.className = 'flyer';
  turner.className = 'flyer-turner';
  if (card) turner.append(face(cardImage(card), 'flyer-front'));
  turner.append(face(CARD_BACK_IMAGE, 'flyer-back'));
  flyer.append(turner);
  return { flyer, turner };
}

export class Flights {
  #layer;
  #abort = new AbortController();
  #animations = new Set();
  #holds = new Map();

  constructor(layer) {
    this.#layer = layer;
  }

  /** Położenie kart w ręce i karta na stosie przed narysowaniem nowego stanu. */
  static snapshot(state) {
    return {
      hand: new Map(handCards().map((card) => [card.dataset.key, card.getBoundingClientRect()])),
      topCard: state?.game?.topCard ?? null,
    };
  }

  /** Przerywa wszystko: na ekranie zostaje narysowany stan. */
  stop() {
    this.#abort.abort();
    for (const animation of this.#animations) animation.cancel();
    this.#animations.clear();
    this.#holds.clear();
    this.#layer.replaceChildren();
  }

  /** Odgrywa zdarzenia po kolei. before pochodzi ze snapshot(). */
  async play(events, state, before) {
    this.stop();
    this.#abort = new AbortController();
    const { signal } = this.#abort;
    const isMine = (event) => event.playerId === state.playerId;
    const has = (type) => events.some((event) => event.type === type);

    // Zasłaniamy z góry wszystko, co ma dopiero dolecieć.
    if (has('game_over')) this.#hold(result());
    if (has('game_started')) [...handCards(), discard()].forEach((card) => this.#hold(card));
    for (const event of events) {
      if (event.type === 'cards_drawn' && isMine(event)) {
        event.cards.forEach(({ id }) => this.#hold(handCard(id)));
      }
    }
    if (has('card_played') && before.topCard) this.#coverDiscard(before.topCard);
    if (!has('game_started')) this.#settleHand(before.hand);

    for (const event of events) {
      if (event.type === 'game_started') await this.#deal(event, state);
      if (event.type === 'first_card') await this.#revealFirstCard(event.card);
      if (event.type === 'card_played') await this.#playCard(event, isMine(event), before);
      if (event.type === 'cards_drawn') await this.#drawCards(event, isMine(event));
      if (event.type === 'game_over') await this.#showResult();
      if (signal.aborted) return;
    }
  }

  async #deal({ playerIds, handSize }, state) {
    const mine = handCards();
    const flights = [];
    const stagger = Math.min(DEAL_MAX_STAGGER_MS, DEAL_SPREAD_MS / (playerIds.length * handSize));
    for (let round = 0; round < handSize; round += 1) {
      for (const playerId of playerIds) {
        const isMe = playerId === state.playerId;
        flights.push(this.#fly({
          from: drawPile(),
          to: isMe ? mine[round] : opponentCard(playerId),
          card: isMe ? state.game.hand.find(({ id }) => String(id) === mine[round]?.dataset.key) : null,
          flip: isMe,
          delay: flights.length * stagger,
          duration: DEAL_MS,
        }));
      }
    }
    await Promise.all(flights);
  }

  #revealFirstCard(card) {
    return this.#fly({ from: drawPile(), to: discard(), card, flip: true, duration: FIRST_CARD_MS });
  }

  async #playCard({ playerId, card }, isMine, before) {
    await this.#fly({
      from: isMine ? before.hand.get(String(card.id)) : opponentCard(playerId),
      to: discard(),
      card,
      // Moja karta jest już odkryta, karta rywala odwraca się w locie.
      flip: !isMine,
      faceUp: isMine,
      duration: PLAY_MS,
    });
    this.#layer.querySelector('.flyer-cover')?.remove();
  }

  async #drawCards({ playerId, count, cards }, isMine) {
    await Promise.all(Array.from({ length: count }, (_, index) => this.#fly({
      from: drawPile(),
      to: isMine ? handCard(cards[index].id) : opponentCard(playerId),
      card: isMine ? cards[index] : null,
      flip: isMine,
      delay: index * DRAW_STAGGER_MS,
      duration: DRAW_MS,
    })));
  }

  async #showResult() {
    this.#release(result());
    await this.#run(result(), { opacity: [0, 1] }, { duration: RESULT_MS });
  }

  /** Karty, które zostały w ręce, płynnie przesuwają się na nowe miejsca. */
  #settleHand(previous) {
    for (const card of handCards()) {
      const from = previous.get(card.dataset.key);
      if (!from?.width) continue;
      const to = card.getBoundingClientRect();
      const x = from.left - to.left;
      const y = from.top - to.top;
      if (Math.abs(x) < 1 && Math.abs(y) < 1) continue;
      this.#run(card, { transform: [`translate(${x}px, ${y}px)`, 'translate(0, 0)'] },
        // add: zachowuje uniesienie kart, które można zagrać.
        { duration: HAND_MS, easing: EASING, composite: 'add' });
    }
  }

  /** Poprzednia karta na wierzchu stosu, dopóki nowa nie doleci. */
  #coverDiscard(card) {
    const rect = discard().getBoundingClientRect();
    const cover = face(cardImage(card), 'flyer-cover');
    cover.style.width = `${rect.width}px`;
    cover.style.transform = `translate(${rect.left}px, ${rect.top}px)`;
    this.#layer.append(cover);
  }

  /** from: element albo zapamiętany prostokąt. to: element, odsłaniany po lądowaniu. */
  async #fly({ from, to, card = null, flip = false, faceUp = false, delay = 0, duration }) {
    const start = from instanceof Element ? from.getBoundingClientRect() : from;
    const end = to?.getBoundingClientRect();
    if (!start?.width || !end?.width) {
      this.#release(to);
      return;
    }

    const { signal } = this.#abort;
    const width = Math.max(start.width, end.width);
    const { flyer, turner } = createFlyer(card);
    flyer.style.width = `${width}px`;
    this.#layer.append(flyer);

    const place = ({ left, top, width: size }) =>
      `translate(${left}px, ${top}px) scale(${size / width})`;
    const timing = { duration, delay, easing: EASING, fill: 'both' };
    const turn = (degrees) => `perspective(800px) rotateY(${degrees}deg)`;
    await Promise.all([
      this.#run(flyer, { transform: [place(start), place(end)] }, timing),
      // Karta czekająca na swoją kolej w rozdaniu nie zasłania talii.
      delay > 0 && this.#run(flyer, { opacity: [0, 1] }, { duration: 1, delay, fill: 'both' }),
      this.#run(turner, {
        transform: [turn(faceUp ? 0 : 180), turn(faceUp || flip ? 0 : 180)],
      }, timing),
    ]);
    if (signal.aborted) return;
    this.#release(to);
    flyer.remove();
  }

  #hold(element) {
    if (!element || this.#holds.has(element)) return;
    const animation = element.animate({ opacity: [0, 0] }, { duration: HOLD_MS });
    this.#holds.set(element, animation);
    this.#track(animation);
  }

  #release(element) {
    this.#holds.get(element)?.cancel();
    this.#holds.delete(element);
  }

  #run(element, keyframes, timing) {
    return this.#track(element.animate(keyframes, timing));
  }

  /** Obietnica kończy się także po anulowaniu animacji. */
  #track(animation) {
    this.#animations.add(animation);
    return animation.finished.catch(() => {}).finally(() => this.#animations.delete(animation));
  }
}
