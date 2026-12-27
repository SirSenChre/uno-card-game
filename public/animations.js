// Reżyser: zamienia zdarzenia z serwera na loty kart i efekty.

import { colorLabel, discard, handCard, handCards, resultPanel } from './board.js';
import {
  announceCaught, announceUno, confetti, penalty, skipPlayer, spreadColor, turnDirection,
} from './effects.js';
import {
  coverDiscard, deal, drawCards, playCard, revealFirstCard, settleHand,
} from './flights.js';
import { Stage } from './stage.js';

const RESULT_MS = 200;

export class Animations {
  #stage;

  constructor(layer) {
    this.#stage = new Stage(layer);
  }

  /** Wygląd stołu przed narysowaniem nowego stanu. */
  static snapshot(state) {
    return {
      hand: new Map(handCards().map((card) => [card.dataset.key, card.getBoundingClientRect()])),
      topCard: state?.game?.topCard ?? null,
      currentColor: state?.game?.currentColor ?? null,
    };
  }

  stop() {
    this.#stage.stop();
  }

  /** Odgrywa zdarzenia jednej aktualizacji. before pochodzi ze snapshot(). */
  async play(events, state, before) {
    const stage = this.#stage;
    const signal = stage.begin();
    const find = (type) => events.find((event) => event.type === type);
    const started = find('game_started');
    const played = find('card_played');
    const over = find('game_over');

    // Zasłaniamy z góry wszystko, co ma dopiero się pojawić.
    let uncoverDiscard = () => {};
    if (over) stage.hold(resultPanel());
    if (started) [...handCards(), discard()].forEach((card) => stage.hold(card));
    if (started || played) stage.hold(colorLabel());
    if (played && before.topCard) uncoverDiscard = coverDiscard(stage, before);
    for (const { type, playerId, cards } of events) {
      if (type === 'cards_drawn' && playerId === state.playerId) {
        cards.forEach(({ id }) => stage.hold(handCard(id)));
      }
    }
    if (!started) settleHand(stage, before.hand);

    if (started) {
      await deal(stage, started, state);
      if (signal.aborted) return;
      await revealFirstCard(stage, find('first_card'));
    }
    if (played) await playCard(stage, played, state, before);
    if (signal.aborted) return;
    uncoverDiscard();
    stage.release(colorLabel());

    // Skutki jednego ruchu dzieją się jednocześnie, żeby nie opóźniać gry.
    await Promise.all(events.map((event) => this.#playEffect(event, events, state)));
    if (signal.aborted || !over) return;

    stage.release(resultPanel());
    await Promise.all([
      stage.run(resultPanel(), { opacity: [0, 1] }, { duration: RESULT_MS }),
      confetti(stage),
    ]);
  }

  #playEffect(event, events, state) {
    const stage = this.#stage;
    switch (event.type) {
      case 'cards_drawn':
        return Promise.all([drawCards(stage, event, state), penalty(stage, event, state)]);
      case 'turn_skipped':
        // Po +2 i +4 stratę kolejki pokazuje już napis lecący do gracza.
        return events.some(({ type }) => type === 'cards_drawn') ? null : skipPlayer(stage, event, state);
      case 'direction_changed': return turnDirection(stage, event);
      case 'color_chosen': return spreadColor(stage, event);
      case 'uno_declared': return announceUno(stage, event, state);
      case 'uno_caught': return announceCaught(stage, event, state);
      default: return null;
    }
  }
}
