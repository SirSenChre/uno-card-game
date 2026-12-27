import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventsFor, startGame } from '../game.js';
import { COLORS } from '../public/cards.js';
import { seededRandomInt } from './helpers.js';

const GAMES_PER_COUNT = 60;
const MOVE_LIMIT = 20_000;

function assertAllCardsPresent(game) {
  const cards = [game.drawPile, game.discardPile, ...game.players.map(({ hand }) => hand)].flat();
  assert.equal(cards.length, 108);
  assert.equal(new Set(cards.map(({ id }) => id)).size, 108);
}

/** Zbiera id wszystkich kart, które gdziekolwiek występują w danych. */
function cardIdsIn(data) {
  if (data === null || typeof data !== 'object') return [];
  const own = 'value' in data && 'color' in data ? [data.id] : [];
  return [...own, ...Object.values(data).flatMap(cardIdsIn)];
}

function assertNothingLeaks(game, events) {
  for (const viewer of game.players) {
    const visible = new Set(cardIdsIn([game.viewFor(viewer.id), eventsFor(events, viewer.id)]));
    const secret = [game.drawPile, ...game.players.filter((p) => p !== viewer).map((p) => p.hand)].flat();
    assert.ok(secret.every(({ id }) => !visible.has(id)), `wyciek kart do ${viewer.id}`);
  }
}

function randomMove(game, randomInt) {
  const { id } = game.currentPlayer;
  const view = game.viewFor(id);
  const wantsToPlay = view.playableCardIds.length > 0 && randomInt(10) > 0;
  if (wantsToPlay) {
    const cardId = view.playableCardIds[randomInt(view.playableCardIds.length)];
    return game.playCard(id, cardId, { color: COLORS[randomInt(4)], uno: randomInt(2) === 0 });
  }
  return view.canPass ? game.pass(id) : game.drawCard(id);
}

function maybeReactToUno(game, randomInt) {
  const pending = game.unoPendingId;
  if (game.phase !== 'playing' || pending === null) return [];
  const catcher = game.players.find(({ id }) => id !== pending).id;
  return [() => [], () => game.declareUno(pending), () => game.catchUno(catcher, pending)][randomInt(3)]();
}

for (let count = 2; count <= 10; count += 1) {
  test(`losowe pełne partie dla ${count} graczy`, () => {
    const ids = Array.from({ length: count }, (_, i) => `p${i}`);
    for (let seed = 0; seed < GAMES_PER_COUNT; seed += 1) {
      const randomInt = seededRandomInt(seed * 100 + count);
      const { game, events } = startGame(ids, { randomInt });
      assertNothingLeaks(game, events);

      let moves = 0;
      while (game.phase === 'playing') {
        moves += 1;
        assert.ok(moves < MOVE_LIMIT, `partia ${seed} się nie kończy`);
        const moveEvents = [...randomMove(game, randomInt), ...maybeReactToUno(game, randomInt)];
        assertAllCardsPresent(game);
        assertNothingLeaks(game, moveEvents);
      }
      assert.ok(game.winnerIds.length > 0);
    }
  });
}

test('losowe partie, z których gracze wychodzą w trakcie', () => {
  for (let seed = 0; seed < 100; seed += 1) {
    const randomInt = seededRandomInt(seed);
    const { game } = startGame(['a', 'b', 'c', 'd', 'e', 'f'], { randomInt });
    for (let moves = 0; game.phase === 'playing'; moves += 1) {
      assert.ok(moves < MOVE_LIMIT, `partia ${seed} się nie kończy`);
      const events = randomInt(25) === 0
        ? game.removePlayer(game.players[randomInt(game.players.length)].id)
        : randomMove(game, randomInt);
      assertAllCardsPresent(game);
      assertNothingLeaks(game, events);
    }
    assert.ok(game.winnerIds.length > 0);
  }
});
