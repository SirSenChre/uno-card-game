import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { GameError, createDeck, eventsFor, startGame } from '../game.js';
import {
  cardId, cardName, handOf, play, seededRandomInt, setupGame, types,
} from './helpers.js';

function throwsCode(action, code) {
  assert.throws(action, (error) => {
    assert.ok(error instanceof GameError, String(error));
    assert.equal(error.code, code);
    return true;
  });
}

const current = (game) => game.currentPlayer.id;

describe('talia i rozdanie', () => {
  test('talia ma 108 kart we właściwych liczbach', () => {
    const deck = createDeck();
    const counts = Map.groupBy(deck, cardName);
    assert.equal(deck.length, 108);
    assert.equal(new Set(deck.map(({ id }) => id)).size, 108);
    assert.equal(counts.size, 54);
    for (const [name, cards] of counts) {
      const expected = name.startsWith('wild') ? 4 : name.endsWith(' 0') ? 1 : 2;
      assert.equal(cards.length, expected, name);
    }
  });

  test('każdy dostaje 7 kart, a pierwsza odkryta jest zawsze cyfrą', () => {
    for (let count = 2; count <= 10; count += 1) {
      const ids = Array.from({ length: count }, (_, i) => `p${i}`);
      for (let seed = 0; seed < 50; seed += 1) {
        const { game, events } = startGame(ids, { randomInt: seededRandomInt(seed) });
        assert.ok(game.players.every(({ hand }) => hand.length === 7));
        assert.match(game.topCard.value, /^\d$/);
        assert.equal(game.currentColor, game.topCard.color);
        assert.equal(game.drawPile.length, 108 - 7 * count - 1);
        assert.deepEqual(types(events), ['game_started', 'first_card', 'turn_changed']);
      }
    }
  });

  test('domyślny generator losowy tasuje karty', () => {
    const order = () => startGame(['a', 'b']).game.drawPile.map(({ id }) => id).join();
    assert.notEqual(order(), order());
  });

  test('liczba graczy musi być od 2 do 10, bez powtórzeń', () => {
    throwsCode(() => startGame(['a']), 'invalid_player_count');
    throwsCode(() => startGame(Array.from({ length: 11 }, (_, i) => i)), 'invalid_player_count');
    throwsCode(() => startGame(['a', 'a']), 'duplicate_player');
  });
});

describe('zagrywanie', () => {
  const hands = { a: ['red 1', 'blue 5', 'blue 7', 'wild'], b: ['red 2', 'red 3'], c: ['red 4', 'red 6'] };

  test('pasuje kolor, symbol albo joker', () => {
    const game = setupGame({ hands });
    assert.deepEqual(
      game.viewFor('a').playableCardIds.sort((x, y) => x - y),
      ['red 1', 'blue 5', 'wild'].map((name) => cardId(game, 'a', name)).sort((x, y) => x - y),
    );
    const events = play(game, 'a', 'blue 5');
    assert.deepEqual(types(events), ['card_played', 'turn_changed']);
    assert.equal(events[0].cardsLeft, 3);
    assert.equal(game.currentColor, 'blue');
    assert.equal(current(game), 'b');
  });

  test('symbole kart akcji też do siebie pasują', () => {
    const game = setupGame({ hands: { a: ['blue skip', 'blue 1', 'blue 2'], b: ['red 1'] }, discard: ['red skip'] });
    play(game, 'a', 'blue skip');
    assert.equal(game.currentColor, 'blue');
  });

  test('błędny ruch jest odrzucany i nie zmienia stanu', () => {
    const game = setupGame({ hands });
    const before = JSON.stringify(game);
    throwsCode(() => play(game, 'a', 'blue 7'), 'card_not_playable');
    throwsCode(() => play(game, 'b', 'red 2'), 'not_your_turn');
    throwsCode(() => game.playCard('a', cardId(game, 'b', 'red 2')), 'card_not_in_hand');
    throwsCode(() => game.playCard('a', undefined), 'card_not_in_hand');
    throwsCode(() => game.playCard('x', 0), 'unknown_player');
    throwsCode(() => play(game, 'a', 'wild'), 'color_required');
    throwsCode(() => play(game, 'a', 'wild', { color: 'pink' }), 'color_required');
    throwsCode(() => game.drawCard('b'), 'not_your_turn');
    throwsCode(() => game.pass('a'), 'must_draw_first');
    assert.equal(JSON.stringify(game), before);
  });

  test('joker ustawia wybrany kolor', () => {
    const game = setupGame({ hands });
    const events = play(game, 'a', 'wild', { color: 'green' });
    assert.deepEqual(types(events), ['card_played', 'color_chosen', 'turn_changed']);
    assert.equal(game.currentColor, 'green');
    assert.deepEqual(game.viewFor('b').playableCardIds, []);
  });
});

describe('karty akcji', () => {
  const rest = { b: ['red 2', 'red 3'], c: ['red 4', 'red 6'] };

  test('Stop pomija następnego gracza', () => {
    const game = setupGame({ hands: { a: ['red skip', 'red 1', 'red 7'], ...rest } });
    const events = play(game, 'a', 'red skip');
    assert.deepEqual(types(events), ['card_played', 'turn_skipped', 'turn_changed']);
    assert.equal(events[1].playerId, 'b');
    assert.equal(current(game), 'c');
  });

  test('zmiana kierunku odwraca kolejność', () => {
    const game = setupGame({ hands: { a: ['red reverse', 'red 1', 'red 7'], ...rest } });
    const events = play(game, 'a', 'red reverse');
    assert.deepEqual(types(events), ['card_played', 'direction_changed', 'turn_changed']);
    assert.equal(game.direction, -1);
    assert.equal(current(game), 'c');
    play(game, 'c', 'red 4', { uno: true });
    assert.equal(current(game), 'b');
  });

  test('przy 2 graczach zmiana kierunku i Stop oddają turę zagrywającemu', () => {
    for (const card of ['red reverse', 'red skip']) {
      const game = setupGame({ hands: { a: [card, 'red 1', 'red 7'], b: ['red 2'] } });
      const events = play(game, 'a', card);
      assert.deepEqual(types(events), ['card_played', 'turn_skipped', 'turn_changed']);
      assert.equal(current(game), 'a');
    }
  });

  test('+2 i +4: następny dobiera, traci kolejkę i nie może dołożyć swojej karty', () => {
    for (const [card, options, count] of [['red draw_2', {}, 2], ['wild_draw_4', { color: 'blue' }, 4]]) {
      const game = setupGame({
        hands: { a: [card, 'red 1', 'red 7'], b: ['blue draw_2', 'wild_draw_4'], c: ['red 4', 'red 6'] },
      });
      const events = play(game, 'a', card, options);
      const drawn = events.find(({ type }) => type === 'cards_drawn');
      assert.deepEqual(types(events).slice(-3), ['cards_drawn', 'turn_skipped', 'turn_changed']);
      assert.equal(drawn.playerId, 'b');
      assert.equal(drawn.count, count);
      assert.equal(handOf(game, 'b').length, 2 + count);
      assert.equal(current(game), 'c');
    }
  });

  test('+4 można zagrać mimo posiadania pasującego koloru', () => {
    const game = setupGame({ hands: { a: ['wild_draw_4', 'red 1', 'red 7'], ...rest } });
    assert.doesNotThrow(() => play(game, 'a', 'wild_draw_4', { color: 'red' }));
  });
});

describe('dobieranie', () => {
  const hands = { a: ['blue 1', 'blue 2'], b: ['blue 3', 'red 8'] };

  test('niepasująca karta kończy turę', () => {
    const game = setupGame({ hands, draw: ['red 9', 'green 7'] });
    assert.deepEqual(types(game.drawCard('a')), ['cards_drawn', 'turn_changed']);
    assert.equal(handOf(game, 'a').length, 3);
    assert.equal(current(game), 'b');
  });

  test('pasującą kartę można zagrać', () => {
    const game = setupGame({ hands, draw: ['green 7', 'red 9'] });
    assert.deepEqual(types(game.drawCard('a')), ['cards_drawn']);
    assert.equal(current(game), 'a');
    const view = game.viewFor('a');
    assert.deepEqual(view.playableCardIds, [cardId(game, 'a', 'red 9')]);
    assert.equal(view.canPass, true);
    assert.equal(view.canDraw, false);
    assert.equal(game.viewFor('b').drawnCardId, null);
    play(game, 'a', 'red 9');
    assert.equal(current(game), 'b');
  });

  test('albo spasować, ale nie dobrać drugi raz', () => {
    const game = setupGame({ hands, draw: ['green 7', 'red 9'] });
    game.drawCard('a');
    throwsCode(() => game.drawCard('a'), 'already_drawn');
    assert.deepEqual(types(game.pass('a')), ['player_passed', 'turn_changed']);
    assert.equal(current(game), 'b');
    throwsCode(() => game.pass('b'), 'must_draw_first');
  });

  test('po dobraniu nie można zagrać innej karty z ręki', () => {
    const game = setupGame({ hands: { a: ['red 1', 'red 2'], b: ['red 3'] }, draw: ['red 9'] });
    game.drawCard('a');
    throwsCode(() => play(game, 'a', 'red 1'), 'only_drawn_card');
  });
});

describe('UNO', () => {
  const hands = { a: ['red 1', 'red 2'], b: ['red 3', 'red 4', 'blue 9'], c: ['red 6', 'red 7', 'blue 8'] };

  test('zgłoszenie razem z zagraniem chroni przed złapaniem', () => {
    const game = setupGame({ hands });
    assert.deepEqual(types(play(game, 'a', 'red 1', { uno: true })), ['card_played', 'uno_declared', 'turn_changed']);
    assert.equal(game.viewFor('b').players[0].saidUno, true);
    throwsCode(() => game.catchUno('b', 'a'), 'nothing_to_catch');
  });

  test('można je zgłosić także po zagraniu, ale tylko raz', () => {
    const game = setupGame({ hands });
    play(game, 'a', 'red 1');
    assert.equal(game.viewFor('b').unoPendingId, 'a');
    assert.deepEqual(game.declareUno('a'), [{ type: 'uno_declared', playerId: 'a' }]);
    throwsCode(() => game.catchUno('b', 'a'), 'nothing_to_catch');
    throwsCode(() => game.declareUno('a'), 'uno_not_available');
  });

  test('każdy inny gracz może złapać: kara 2 karty, tura bez zmian', () => {
    const game = setupGame({ hands });
    play(game, 'a', 'red 1');
    throwsCode(() => game.catchUno('a', 'a'), 'cannot_catch_self');
    const events = game.catchUno('c', 'a');
    assert.deepEqual(types(events), ['uno_caught', 'cards_drawn']);
    assert.equal(events[1].reason, 'uno_penalty');
    assert.equal(handOf(game, 'a').length, 3);
    assert.equal(current(game), 'b');
    throwsCode(() => game.catchUno('b', 'a'), 'nothing_to_catch');
    throwsCode(() => game.declareUno('a'), 'uno_not_available');
  });

  test('ruch następnego gracza zamyka czas na złapanie i zgłoszenie', () => {
    for (const move of [(game) => play(game, 'b', 'red 3'), (game) => game.drawCard('b')]) {
      const game = setupGame({ hands });
      play(game, 'a', 'red 1');
      move(game);
      throwsCode(() => game.catchUno('c', 'a'), 'nothing_to_catch');
      throwsCode(() => game.declareUno('a'), 'uno_not_available');
    }
  });

  test('nie można zgłosić UNO, mając więcej kart, a flaga przy zagraniu jest ignorowana', () => {
    const game = setupGame({ hands });
    throwsCode(() => game.declareUno('a'), 'uno_not_available');
    throwsCode(() => game.catchUno('a', null), 'nothing_to_catch');
    play(game, 'a', 'red 1', { uno: true });
    assert.deepEqual(types(play(game, 'b', 'red 3', { uno: true })), ['card_played', 'turn_changed']);
  });

  test('dobranie kart unieważnia zgłoszone UNO', () => {
    const game = setupGame({ hands: { a: ['red 1', 'red 2'], b: ['red draw_2', 'red 4', 'red 6'] } });
    play(game, 'a', 'red 1', { uno: true });
    play(game, 'b', 'red draw_2');
    assert.deepEqual(game.viewFor('b').players[0], { id: 'a', cardCount: 3, saidUno: false });
  });
});

describe('pusta talia', () => {
  test('odrzucone karty oprócz wierzchniej wracają do talii, jokery bez koloru', () => {
    const game = setupGame({
      hands: { a: ['blue 1', 'blue 2'], b: ['blue 3'] },
      discard: ['wild', 'green 4', 'wild_draw_4', 'red 5'],
      draw: [],
    });
    const events = game.drawCard('a');
    assert.deepEqual(types(events).slice(0, 2), ['pile_reshuffled', 'cards_drawn']);
    assert.equal(events[0].drawPileCount, 3);
    assert.deepEqual(game.discardPile.map(cardName), ['red 5']);
    const moved = [...game.drawPile, handOf(game, 'a').at(-1)];
    assert.deepEqual(moved.map(cardName).sort(), ['green 4', 'wild', 'wild_draw_4']);
  });

  test('kara jest dobierana częściowo przed i po przetasowaniu', () => {
    const game = setupGame({
      hands: { a: ['wild_draw_4', 'red 1', 'red 2'], b: ['blue 3'] },
      discard: ['green 1', 'green 2', 'green 3', 'red 5'],
      draw: ['yellow 1'],
    });
    const events = play(game, 'a', 'wild_draw_4', { color: 'blue' });
    assert.equal(events.find(({ type }) => type === 'cards_drawn').count, 4);
    assert.equal(handOf(game, 'b').length, 5);
    assert.equal(game.topCard.value, 'wild_draw_4');
    assert.equal(game.currentColor, 'blue');
  });

  test('gdy kart jest za mało, kara jest mniejsza', () => {
    const game = setupGame({
      hands: { a: ['wild_draw_4', 'red 1', 'red 2'], b: ['blue 3'], c: ['blue 4'] },
      draw: ['yellow 1'],
    });
    const events = play(game, 'a', 'wild_draw_4', { color: 'blue' });
    assert.equal(events.find(({ type }) => type === 'cards_drawn').count, 2);
    assert.equal(current(game), 'c');
  });

  test('bez kart w obu stosach tura przechodzi dalej, a zagranie przerywa blokadę', () => {
    const game = setupGame({ hands: { a: ['blue 1', 'blue 2'], b: ['red 3', 'red 4', 'red 6'] }, draw: [] });
    const events = game.drawCard('a');
    assert.deepEqual(types(events), ['cards_drawn', 'turn_changed']);
    assert.equal(events[0].count, 0);
    play(game, 'b', 'red 3');
    game.drawCard('a');
    assert.equal(game.phase, 'playing');
  });

  test('pełna runda bez ruchu kończy grę: wygrywa najmniej kart, możliwy remis', () => {
    const game = setupGame({
      hands: { a: ['blue 1', 'blue 2'], b: ['blue 3'], c: ['blue 4'] }, draw: [],
    });
    game.drawCard('a');
    game.drawCard('b');
    assert.deepEqual(game.drawCard('c').at(-1), { type: 'game_over', winnerIds: ['b', 'c'], reason: 'blocked' });
    assert.equal(game.phase, 'finished');
  });
});

describe('koniec gry', () => {
  test('wygrywa pierwszy gracz bez kart i nic więcej nie można zrobić', () => {
    const game = setupGame({ hands: { a: ['red 1'], b: ['red 2'] } });
    const events = play(game, 'a', 'red 1');
    assert.deepEqual(events.at(-1), { type: 'game_over', winnerIds: ['a'], reason: 'empty_hand' });
    const view = game.viewFor('b');
    assert.equal(view.currentPlayerId, null);
    assert.equal(view.canDraw, false);
    throwsCode(() => game.drawCard('b'), 'game_finished');
    throwsCode(() => play(game, 'b', 'red 2'), 'game_finished');
    throwsCode(() => game.declareUno('a'), 'game_finished');
    throwsCode(() => game.catchUno('b', 'a'), 'game_finished');
  });

  test('ostatnia karta +2 kończy grę bez dobierania', () => {
    const game = setupGame({ hands: { a: ['red draw_2'], b: ['red 2'] } });
    assert.deepEqual(types(play(game, 'a', 'red draw_2')), ['card_played', 'game_over']);
    assert.equal(handOf(game, 'b').length, 1);
  });
});

describe('wyjście gracza', () => {
  const hands = { a: ['red 1', 'red 2'], b: ['red 3', 'red 4'], c: ['red 6', 'red 7'], d: ['red 8', 'red 9'] };

  test('karty wracają na spód talii, a tura innych się nie zmienia', () => {
    for (const leaver of ['a', 'd']) {
      const game = setupGame({ hands, draw: ['green 1'] });
      game.turnIndex = 2;
      assert.deepEqual(game.removePlayer(leaver), [{ type: 'cards_returned', playerId: leaver, count: 2 }]);
      assert.equal(current(game), 'c');
      assert.equal(game.drawPile.length, 3);
      assert.equal(cardName(game.drawPile.at(-1)), 'green 1');
    }
  });

  test('gdy wychodzi gracz na ruchu, gra następny zgodnie z kierunkiem', () => {
    for (const [turnIndex, direction, next] of [[0, 1, 'b'], [3, 1, 'a'], [0, -1, 'd'], [3, -1, 'c']]) {
      const game = setupGame({ hands });
      Object.assign(game, { turnIndex, direction });
      const events = game.removePlayer(current(game));
      assert.deepEqual(events.at(-1), { type: 'turn_changed', playerId: next });
      assert.equal(current(game), next);
    }
  });

  test('wyjście po dobraniu karty nie blokuje następnego gracza', () => {
    const game = setupGame({ hands, draw: ['green 1', 'red 0'] });
    game.drawCard('a');
    game.removePlayer('a');
    assert.equal(game.viewFor('b').canDraw, true);
  });

  test('nie można złapać gracza, który wyszedł', () => {
    const game = setupGame({ hands });
    play(game, 'a', 'red 1');
    game.removePlayer('a');
    throwsCode(() => game.catchUno('b', 'a'), 'nothing_to_catch');
  });

  test('ostatni pozostały gracz wygrywa', () => {
    const game = setupGame({ hands: { a: ['red 1'], b: ['red 2'] } });
    assert.deepEqual(game.removePlayer('b').at(-1), { type: 'game_over', winnerIds: ['a'], reason: 'players_left' });
  });
});

describe('prywatność', () => {
  test('dobrane karty widzi tylko ten, kto je dobrał', () => {
    const game = setupGame({ hands: { a: ['red draw_2', 'red 1', 'red 7'], b: ['red 2'], c: ['red 3'] } });
    const events = play(game, 'a', 'red draw_2');
    const drawnFor = (id) => eventsFor(events, id).find(({ type }) => type === 'cards_drawn');
    assert.equal(drawnFor('b').cards.length, 2);
    assert.equal('cards' in drawnFor('a'), false);
    assert.equal('cards' in drawnFor('c'), false);
    assert.equal(drawnFor('c').count, 2);
  });

  test('zmiana otrzymanego widoku nie wpływa na grę', () => {
    const game = setupGame({ hands: { a: ['red 1', 'red 2'], b: ['red 3'] } });
    game.viewFor('a').hand.length = 0;
    assert.equal(handOf(game, 'a').length, 2);
  });
});
