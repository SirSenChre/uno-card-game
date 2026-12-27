// Miejsca na ekranie gry, między którymi poruszają się animacje.

const byKey = (id, key) =>
  [...document.getElementById(id).children].find(({ dataset }) => dataset.key === String(key));

export const drawPile = () => document.getElementById('draw-pile');
export const discard = () => document.getElementById('discard');
export const table = () => document.getElementById('table');
export const colorLabel = () => document.getElementById('color');
export const directionArrows = () => document.getElementById('direction');
export const resultPanel = () => document.getElementById('result');
export const handCards = () => [...document.getElementById('hand').children];
export const handCard = (cardId) => byKey('hand', cardId);
export const opponentCard = (playerId) => byKey('opponents', playerId)?.querySelector('.card');

/** Miejsce gracza: jego pole u góry albo, dla mnie, moja ręka. */
export function playerSpot(playerId, state) {
  return playerId === state.playerId
    ? document.getElementById('hand')
    : byKey('opponents', playerId);
}
