// Loty kart: rozdawanie, zagrywanie, dobieranie i układanie ręki.

import { discard, drawPile, handCard, handCards, opponentCard } from './board.js';
import { CARD_BACK_IMAGE, cardImage } from './cards.js';

const PLAY_MS = 320;
const DRAW_MS = 300;
const DRAW_STAGGER_MS = 90;
const FIRST_CARD_MS = 380;
const HAND_MS = 260;
const DEAL_MS = 280;
// Całe rozdanie trwa podobnie długo dla 2 i dla 10 graczy.
const DEAL_SPREAD_MS = 850;
const DEAL_MAX_STAGGER_MS = 60;

const EASING = 'cubic-bezier(0.4, 0.15, 0.3, 1)';

function createFace(src, className) {
  const element = document.createElement('div');
  const image = document.createElement('img');
  element.className = `card ${className}`;
  image.src = src;
  image.alt = '';
  element.append(image);
  return element;
}

/**
 * Przelot kopii karty. from: element albo zapamiętany prostokąt.
 * to: zasłonięty element, który pojawia się po lądowaniu.
 */
async function fly(stage, { from, to, card = null, flip = false, faceUp = false, delay = 0, duration }) {
  const start = from instanceof Element ? from.getBoundingClientRect() : from;
  const end = to?.getBoundingClientRect();
  if (!start?.width || !end?.width) {
    stage.release(to);
    return;
  }

  const width = Math.max(start.width, end.width);
  const flyer = document.createElement('div');
  const turner = document.createElement('div');
  flyer.className = 'flyer';
  flyer.style.width = `${width}px`;
  turner.className = 'flyer-turner';
  if (card) turner.append(createFace(cardImage(card), 'flyer-front'));
  turner.append(createFace(CARD_BACK_IMAGE, 'flyer-back'));
  flyer.append(turner);
  stage.add(flyer);

  const place = ({ left, top, width: size }) =>
    `translate(${left}px, ${top}px) scale(${size / width})`;
  const turn = (degrees) => `perspective(800px) rotateY(${degrees}deg)`;
  const timing = { duration, delay, easing: EASING, fill: 'both' };
  await Promise.all([
    stage.run(flyer, { transform: [place(start), place(end)] }, timing),
    // Karta czekająca na swoją kolej w rozdaniu nie zasłania talii.
    delay > 0 && stage.run(flyer, { opacity: [0, 1] }, { duration: 1, delay, fill: 'both' }),
    stage.run(turner, {
      transform: [turn(faceUp ? 0 : 180), turn(faceUp || flip ? 0 : 180)],
    }, timing),
  ]);
  stage.release(to);
  flyer.remove();
}

export async function deal(stage, { playerIds, handSize }, state) {
  const mine = handCards();
  const flights = [];
  const stagger = Math.min(DEAL_MAX_STAGGER_MS, DEAL_SPREAD_MS / (playerIds.length * handSize));
  for (let round = 0; round < handSize; round += 1) {
    for (const playerId of playerIds) {
      const isMe = playerId === state.playerId;
      flights.push(fly(stage, {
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

export function revealFirstCard(stage, { card }) {
  return fly(stage, { from: drawPile(), to: discard(), card, flip: true, duration: FIRST_CARD_MS });
}

export function playCard(stage, { playerId, card }, state, before) {
  const isMine = playerId === state.playerId;
  return fly(stage, {
    from: isMine ? before.hand.get(String(card.id)) : opponentCard(playerId),
    to: discard(),
    card,
    // Moja karta jest już odkryta, karta rywala odwraca się w locie.
    flip: !isMine,
    faceUp: isMine,
    duration: PLAY_MS,
  });
}

export async function drawCards(stage, { playerId, count, cards }, state) {
  const isMine = playerId === state.playerId;
  await Promise.all(Array.from({ length: count }, (_, index) => fly(stage, {
    from: drawPile(),
    to: isMine ? handCard(cards[index].id) : opponentCard(playerId),
    card: isMine ? cards[index] : null,
    flip: isMine,
    delay: index * DRAW_STAGGER_MS,
    duration: DRAW_MS,
  })));
}

/** Karty, które zostały w ręce, płynnie przesuwają się na nowe miejsca. */
export function settleHand(stage, previous) {
  for (const card of handCards()) {
    const from = previous.get(card.dataset.key);
    if (!from?.width) continue;
    const to = card.getBoundingClientRect();
    const x = from.left - to.left;
    const y = from.top - to.top;
    if (Math.abs(x) < 1 && Math.abs(y) < 1) continue;
    stage.run(card, { transform: [`translate(${x}px, ${y}px)`, 'translate(0, 0)'] },
      // add: zachowuje uniesienie kart, które można zagrać.
      { duration: HAND_MS, easing: EASING, composite: 'add' });
  }
}

/** Zasłania stos poprzednią kartą i jej kolorem. Zwraca funkcję, która ją zdejmuje. */
export function coverDiscard(stage, { topCard, currentColor }) {
  const rect = discard().getBoundingClientRect();
  const cover = createFace(cardImage(topCard), 'flyer-cover');
  cover.style.width = `${rect.width}px`;
  cover.style.transform = `translate(${rect.left}px, ${rect.top}px)`;
  cover.style.setProperty('--current-color', `var(--${currentColor})`);
  stage.add(cover);
  return () => cover.remove();
}
