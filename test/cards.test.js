import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import {
  CARD_BACK_IMAGE, allCardFaces, cardImage, cardLabel,
} from '../public/cards.js';

const CARDS_DIR = new URL('../public/cards/', import.meta.url);

// Porównujemy z listą z readdir, a nie przez otwarcie pliku, bo Windows
// nie rozróżnia wielkości liter i ukryłby błędną nazwę.
test('każda karta ma dokładnie jeden plik i nie ma plików zbędnych', async () => {
  const expected = [...allCardFaces().map(cardImage), CARD_BACK_IMAGE]
    .map((path) => path.replace('/cards/', ''));
  const actual = await readdir(CARDS_DIR);

  assert.equal(allCardFaces().length, 54);
  assert.deepEqual(actual.sort(), expected.sort());
});

test('rozszerzenie pliku zgadza się z faktycznym typem', async () => {
  const signatures = { jpg: 'ffd8ff', png: '89504e470d0a1a0a' };

  for (const path of allCardFaces().map(cardImage)) {
    const bytes = await readFile(new URL(`../public${path}`, import.meta.url));
    const signature = signatures[path.split('.').pop()];
    assert.ok(bytes.toString('hex', 0, 8).startsWith(signature), path);
  }
});

test('każda karta ma inną etykietę', () => {
  const labels = allCardFaces().map(cardLabel);
  assert.equal(new Set(labels).size, 54);
  assert.equal(cardLabel({ color: 'red', value: 'draw_2' }), 'Czerwony +2');
  assert.equal(cardLabel({ color: null, value: 'wild_draw_4' }), 'Joker +4');
});
