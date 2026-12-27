import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';

const PUBLIC_DIR = new URL('../public/', import.meta.url);
// Metody tablic dodane dopiero w Safari 16.
const MISSING = /\.(toSorted|toReversed|toSpliced|with)\(/;

test('kod dla przeglądarki nie używa metod tablic, których nie ma w iOS 15', async () => {
  const files = (await readdir(PUBLIC_DIR)).filter((name) => name.endsWith('.js'));
  assert.ok(files.includes('app.js'));
  for (const name of files) {
    assert.doesNotMatch(await readFile(new URL(name, PUBLIC_DIR), 'utf8'), MISSING, name);
  }
});

test('jednostki cqh i cqw są tylko w @supports, bo iOS 15 ich nie zna', async () => {
  for (const name of (await readdir(PUBLIC_DIR)).filter((file) => file.endsWith('.css'))) {
    const css = await readFile(new URL(name, PUBLIC_DIR), 'utf8');
    // Bloki @supports z jednym poziomem reguł w środku.
    const withoutSupports = css.replace(/@supports[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
    assert.doesNotMatch(withoutSupports, /\d(cqh|cqw)\b/, name);
  }
});
