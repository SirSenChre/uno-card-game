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

test('grafiki kart to naprawdę WebP, a zera mają przezroczystość', async () => {
  const ALPHA_FLAG = 0x10;

  for (const card of allCardFaces()) {
    const path = cardImage(card);
    const bytes = await readFile(new URL(`../public${path}`, import.meta.url));
    assert.equal(bytes.toString('latin1', 0, 4), 'RIFF', path);
    assert.equal(bytes.toString('latin1', 8, 12), 'WEBP', path);
    if (card.value === '0') {
      // Rozszerzony nagłówek VP8X: bajt 20 to flagi pliku.
      assert.equal(bytes.toString('latin1', 12, 16), 'VP8X', path);
      assert.ok(bytes[20] & ALPHA_FLAG, path);
    }
  }
});

test('każda karta ma inną etykietę', () => {
  const labels = allCardFaces().map(cardLabel);
  assert.equal(new Set(labels).size, 54);
  assert.equal(cardLabel({ color: 'red', value: 'draw_2' }), 'Czerwony +2');
  assert.equal(cardLabel({ color: null, value: 'wild_draw_4' }), 'Joker +4');
});
