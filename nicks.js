// Czyszczenie i porównywanie nicków.

import { GameError } from './game.js';

/** Limit widocznych znaków; dłuższy nick jest skracany. */
export const NICK_MAX_LENGTH = 16;
/** Limit całego tekstu. Złożone emoji to jeden widoczny znak, ale nawet kilkanaście w tekście. */
export const NICK_MAX_TEXT_LENGTH = 200;

// \p{RGI_Emoji} to zamknięta lista poprawnych emoji, także złożonych: rodzin, flag
// i odcieni skóry. Poza nimi znaki niewidoczne (sterujące, ZWJ, selektory wariantu,
// puste litery) mogłyby udawać cudzy nick, więc są usuwane.
const EMOJI_OR_INVISIBLE = /(?<emoji>\p{RGI_Emoji})|[\p{C}\p{Default_Ignorable_Code_Point}\u2800]/gv;
// Żaden język nie potrzebuje tylu znaków łączących nad jedną literą.
const TOO_MANY_MARKS = /\p{M}{5}/u;
const VISIBLE = /[^\p{M}\s]/u;

const segmenter = new Intl.Segmenter('pl', { granularity: 'grapheme' });

export function cleanNick(value) {
  const text = typeof value === 'string' ? value.normalize('NFC') : '';
  const tooLong = text.length > NICK_MAX_TEXT_LENGTH;
  const nick = text.slice(0, NICK_MAX_TEXT_LENGTH)
    .replace(EMOJI_OR_INVISIBLE, (match, emoji) => emoji ?? '')
    .replace(/\s+/g, ' ')
    // Usunięty znak mógł rozdzielać literę i jej akcent.
    .normalize('NFC')
    .trim();
  if (tooLong || TOO_MANY_MARKS.test(nick)) {
    throw new GameError('invalid_nick', 'Ten nick jest za długi. Wybierz prostszy.');
  }
  if (!VISIBLE.test(nick)) throw new GameError('invalid_nick', 'Podaj nick.');
  return Array.from(segmenter.segment(nick), ({ segment }) => segment)
    .slice(0, NICK_MAX_LENGTH).join('').trim();
}

/** Nicki o tym samym kluczu wyglądają tak samo albo prawie tak samo. */
export function nickKey(nick) {
  // Selektor wariantu zmienia tylko styl emoji, np. ❤ i ❤️.
  return nick.normalize('NFKC').replace(/\uFE0F/g, '').toLocaleLowerCase('pl').normalize('NFKC');
}
