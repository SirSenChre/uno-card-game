import {
  CARD_BACK_IMAGE, COLORS, COLOR_LABELS, allCardFaces, cardImage, cardLabel,
} from './cards.js';

const statusElement = document.querySelector('#status');
const groupsElement = document.querySelector('#groups');

/** Dodaje kartę do siatki; zwraca obietnicę: true, jeśli grafika się wczytała. */
function addCard(grid, src, label) {
  const figure = document.createElement('figure');
  const card = document.createElement('div');
  const image = document.createElement('img');
  const caption = document.createElement('figcaption');

  card.className = 'card';
  image.alt = label;
  caption.textContent = label;
  card.append(image);
  figure.append(card, caption);
  grid.append(figure);

  return new Promise((resolve) => {
    image.addEventListener('load', () => resolve(true));
    image.addEventListener('error', () => {
      card.classList.add('card-missing');
      resolve(false);
    });
    image.src = src;
  });
}

function addGroup(title, cards) {
  const heading = document.createElement('h2');
  const grid = document.createElement('div');
  heading.textContent = title;
  grid.className = 'card-grid';
  groupsElement.append(heading, grid);
  return cards.map(({ src, label }) => addCard(grid, src, label));
}

const faces = allCardFaces();
const toView = (card) => ({ src: cardImage(card), label: cardLabel(card) });

const results = await Promise.all([
  ...COLORS.flatMap((color) =>
    addGroup(COLOR_LABELS[color], faces.filter((card) => card.color === color).map(toView))),
  ...addGroup('Jokery', faces.filter((card) => card.color === null).map(toView)),
  ...addGroup('Rewers', [{ src: CARD_BACK_IMAGE, label: 'Rewers' }]),
]);

const loaded = results.filter(Boolean).length;
statusElement.textContent = loaded === results.length
  ? `Wczytano wszystkie grafiki: ${faces.length} kart i rewers.`
  : `Wczytano ${loaded} z ${results.length} grafik. Brakujące mają czerwoną ramkę.`;
