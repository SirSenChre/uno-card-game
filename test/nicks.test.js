import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { NICK_MAX_TEXT_LENGTH, cleanNick, nickKey } from '../nicks.js';

const FAMILY = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
const HEART = '\u2764\uFE0F';
const invalid = (nick) => assert.throws(() => cleanNick(nick), { code: 'invalid_nick' });

test('NFC i NFD to ten sam nick', () => {
  const nfd = 'Żółw'.normalize('NFD');
  assert.notEqual(nfd, 'Żółw');
  assert.equal(cleanNick(nfd), 'Żółw');
  assert.equal(nickKey(cleanNick(nfd)), nickKey('żÓŁW'));
});

test('porównanie pomija wielkość liter, odmiany zapisu i styl emoji', () => {
  assert.equal(nickKey('ＡＬＡ'), nickKey('ala'));
  assert.equal(nickKey('ﬁlip'), nickKey('Filip'));
  assert.equal(nickKey(HEART), nickKey('\u2764'));
  assert.notEqual(nickKey('Ala'), nickKey('Ola'));
});

test('złożone emoji zostają w całości', () => {
  for (const emoji of [
    FAMILY,
    HEART,
    '🇵🇱',
    '👍🏽',
    '1️⃣',
    '🏳️‍🌈',
    '🏴󠁧󠁢󠁥󠁮󠁧󠁿',
  ]) {
    assert.equal(cleanNick(`Ala ${emoji}`), `Ala ${emoji}`);
    assert.equal(cleanNick(emoji.repeat(3)), emoji.repeat(3));
  }
});

test('niewidoczne znaki poza emoji znikają', () => {
  for (const hidden of ['\u200D', '\uFE0F', '\u200B', '\u202E', '\u034F', '\u3164', '\u{E0041}', '\u2800', '\0']) {
    assert.equal(cleanNick(`A${hidden}la${hidden}`), 'Ala', JSON.stringify(hidden));
    assert.equal(cleanNick(`1${hidden}2`), '12');
    invalid(hidden);
  }
  assert.equal(cleanNick(`${FAMILY}\u200D\uFE0F`), FAMILY);
  assert.equal(cleanNick(`\u200D${FAMILY}A\u200D`), `${FAMILY}A`);
  // Usunięty znak nie może zostawić rozdzielonego akcentu.
  assert.equal(cleanNick('o\u200D\u0301'), 'ó');
});

test('limit 16 liczy widoczne znaki i nie rozcina emoji', () => {
  assert.equal(cleanNick('a'.repeat(30)), 'a'.repeat(16));
  assert.equal(cleanNick(FAMILY.repeat(16)), FAMILY.repeat(16));
  assert.equal(cleanNick('🇵🇱'.repeat(20)), '🇵🇱'.repeat(16));
  assert.equal(cleanNick(`${'a'.repeat(15)}${FAMILY}b`), `${'a'.repeat(15)}${FAMILY}`);
});

test('nadmiar znaków łączących i za długi tekst są odrzucane', () => {
  invalid(`Z${'\u0301'.repeat(300)}`);
  invalid(`Z${'\u0335'.repeat(20)}ola`);
  invalid('\u0301');
  invalid('a'.repeat(NICK_MAX_TEXT_LENGTH + 1));
  // Wietnamskie litery z dwoma znakami są w porządku.
  assert.equal(cleanNick('Nguyễn'.normalize('NFD')), 'Nguyễn');
});

test('brak nicku i zły typ', () => {
  for (const nick of ['', '  \n', null, undefined, 5, { a: 1 }, ['Ala']]) invalid(nick);
});

test('formularz pozwala wpisać tyle, ile przyjmuje serwer', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, new RegExp(`id="nick" maxlength="${NICK_MAX_TEXT_LENGTH}"`));
});
