// Efekty specjalne: karty akcji, UNO i wygrana. Każdy trwa najwyżej 800 ms.

import { colorLabel, directionArrows, discard, playerSpot, table } from './board.js';
import { nickOf } from './messages.js';

const SKIP_MS = 600;
const SHAKE_MS = 350;
const DIRECTION_MS = 650;
const PENALTY_MS = 750;
const COLOR_MS = 600;
const BANNER_MS = 800;
const CONFETTI_MS = 800;
const CONFETTI_COUNT = 80;

const PENALTY_LABELS = { draw_2: '+2', wild_draw_4: '+4' };
const CONFETTI_COLORS = ['red', 'yellow', 'green', 'blue'];

function center(element) {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { x: left + width / 2, y: top + height / 2 };
}

/** transform, który ustawia środek elementu w podanym punkcie. */
const at = ({ x, y }, rest = '') => `translate(${x}px, ${y}px) translate(-50%, -50%) ${rest}`;

function addEffect(stage, className, text = '') {
  const element = document.createElement('div');
  element.className = `effect ${className}`;
  element.textContent = text;
  return stage.add(element);
}

async function runOnce(stage, element, keyframes, timing) {
  await stage.run(element, keyframes, { easing: 'ease-out', fill: 'both', ...timing });
  element.remove();
}

function shake(stage, element) {
  return stage.run(element, {
    transform: [0, -6, 6, -4, 3, 0].map((x) => `translateX(${x}px)`),
  }, { duration: SHAKE_MS, composite: 'add' });
}

/** Stop: znak zakazu ląduje na graczu, który traci kolejkę. */
export async function skipPlayer(stage, { playerId }, state) {
  const spot = playerSpot(playerId, state);
  if (!spot) return;
  const point = center(spot);
  await Promise.all([
    shake(stage, spot),
    runOnce(stage, addEffect(stage, 'effect-skip'), [
      { transform: at(point, 'scale(2.4) rotate(-90deg)'), opacity: 0 },
      { transform: at(point, 'scale(1)'), opacity: 1, offset: 0.35 },
      { transform: at(point, 'scale(1)'), opacity: 1, offset: 0.75 },
      { transform: at(point, 'scale(0.8)'), opacity: 0 },
    ], { duration: SKIP_MS }),
  ]);
}

/** Zmiana kierunku: strzałki na stole obracają się i odwracają. */
export function turnDirection(stage, { direction }) {
  // Strzałki po obrocie o 180 stopni wyglądają tak samo, więc koniec pasuje do stanu.
  return stage.run(directionArrows(), {
    transform: [
      `scale(1) scaleX(${-direction}) rotate(0deg)`,
      'scale(1.15) scaleX(0.15) rotate(90deg)',
      `scale(1) scaleX(${direction}) rotate(180deg)`,
    ],
    opacity: [0.4, 1, 1, 0.4],
  }, { duration: DIRECTION_MS, easing: 'ease-in-out' });
}

/** +2 i +4: napis wyskakuje ze stosu i leci do gracza, który dobiera. */
export async function penalty(stage, { playerId, reason }, state) {
  const spot = playerSpot(playerId, state);
  const label = PENALTY_LABELS[reason];
  if (!spot || !label) return;
  const from = center(discard());
  const to = center(spot);
  await runOnce(stage, addEffect(stage, 'effect-penalty', label), [
    { transform: at(from, 'scale(0.3)'), opacity: 0 },
    { transform: at(from, 'scale(1.5)'), opacity: 1, offset: 0.3 },
    { transform: at(from, 'scale(1.3)'), opacity: 1, offset: 0.45 },
    { transform: at(to, 'scale(0.8)'), opacity: 1, offset: 0.85 },
    { transform: at(to, 'scale(1.2)'), opacity: 0 },
  ], { duration: PENALTY_MS });
}

/** Wybór koloru: od stosu rozchodzi się fala w nowym kolorze. */
export async function spreadColor(stage, { color }) {
  const point = center(discard());
  const wave = addEffect(stage, 'effect-wave');
  wave.style.background = `var(--${color})`;
  await Promise.all([
    stage.run(colorLabel(), { transform: ['scale(1)', 'scale(1.5)', 'scale(1)'] }, { duration: COLOR_MS }),
    runOnce(stage, wave, [
      { transform: at(point, 'scale(0.2)'), opacity: 0.85 },
      { transform: at(point, 'scale(1)'), opacity: 0 },
    ], { duration: COLOR_MS }),
  ]);
}

async function banner(stage, className, title, nick) {
  const element = addEffect(stage, `effect-banner ${className}`, title);
  const name = document.createElement('span');
  name.textContent = nick;
  element.append(name);
  const { left, top, width, height } = table().getBoundingClientRect();
  const point = { x: left + width / 2, y: top + height * 0.3 };
  await runOnce(stage, element, [
    { transform: at(point, 'scale(0.2) rotate(-20deg)'), opacity: 0 },
    { transform: at(point, 'scale(1.15) rotate(-6deg)'), opacity: 1, offset: 0.25 },
    { transform: at(point, 'scale(1) rotate(-6deg)'), opacity: 1, offset: 0.4 },
    { transform: at(point, 'scale(1) rotate(-6deg)'), opacity: 1, offset: 0.8 },
    { transform: at(point, 'scale(1.1) rotate(-6deg)'), opacity: 0 },
  ], { duration: BANNER_MS });
}

export function announceUno(stage, { playerId }, state) {
  return banner(stage, 'effect-uno', 'UNO!', nickOf(state, playerId));
}

export function announceCaught(stage, { playerId }, state) {
  return banner(stage, 'effect-caught', 'Bez UNO!', nickOf(state, playerId));
}

/** Wygrana: wybuch konfetti ze środka ekranu. */
export async function confetti(stage) {
  const start = { x: innerWidth / 2, y: innerHeight * 0.4 };
  const reach = Math.min(innerWidth, 700) * 0.6;
  await Promise.all(Array.from({ length: CONFETTI_COUNT }, (_, index) => {
    const piece = addEffect(stage, 'effect-confetti');
    piece.style.background = `var(--${CONFETTI_COLORS[index % CONFETTI_COLORS.length]})`;
    const angle = Math.random() * 2 * Math.PI;
    const distance = reach * (0.35 + Math.random() * 0.65);
    const x = Math.cos(angle) * distance;
    const y = Math.sin(angle) * distance - 80;
    const spin = (Math.random() - 0.5) * 1080;
    return runOnce(stage, piece, [
      { transform: at(start, 'rotate(0deg) scale(0.4)'), opacity: 1 },
      {
        transform: at({ x: start.x + x, y: start.y + y }, `rotate(${spin * 0.6}deg) scale(1)`),
        opacity: 1,
        offset: 0.55,
        easing: 'ease-in',
      },
      { transform: at({ x: start.x + x * 1.1, y: start.y + y + 180 }, `rotate(${spin}deg) scale(1)`), opacity: 0 },
    ], { duration: CONFETTI_MS });
  }));
}
