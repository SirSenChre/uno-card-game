// Opis wyglądu kart: nazwy plików graficznych i polskie etykiety.
// Karta to { color, value }; jokery mają color === null.

export const COLORS = ['red', 'yellow', 'green', 'blue'];

export const COLOR_VALUES = [
  '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
  'skip', 'reverse', 'draw_2',
];

export const WILD_VALUES = ['wild', 'wild_draw_4'];

export const CARD_BACK_IMAGE = '/cards/back.svg';

export const COLOR_LABELS = {
  red: 'Czerwony',
  yellow: 'Żółty',
  green: 'Zielony',
  blue: 'Niebieski',
};

const VALUE_LABELS = {
  skip: 'Stop',
  reverse: 'Zmiana kierunku',
  draw_2: '+2',
  wild: 'Joker',
  wild_draw_4: 'Joker +4',
};

/** Wszystkie 54 różne wzory kart. */
export function allCardFaces() {
  return [
    ...COLORS.flatMap((color) => COLOR_VALUES.map((value) => ({ color, value }))),
    ...WILD_VALUES.map((value) => ({ color: null, value })),
  ];
}

export function cardImage({ color, value }) {
  if (WILD_VALUES.includes(value)) return `/cards/${value}.jpg`;
  // Zera w paczce źródłowej są plikami PNG, pozostałe karty to JPEG.
  const extension = value === '0' ? 'png' : 'jpg';
  return `/cards/${color}_${value}.${extension}`;
}

export function cardLabel({ color, value }) {
  const label = VALUE_LABELS[value] ?? value;
  return WILD_VALUES.includes(value) ? label : `${COLOR_LABELS[color]} ${label}`;
}
