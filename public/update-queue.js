// Kolejka aktualizacji z serwera. Pokazuje je po kolei, czekając na animacje.
// Przy zaległościach porzuca animacje i od razu pokazuje aktualny stan.

const MAX_WAITING = 2;

export class UpdateQueue {
  #handlers;
  #waiting = [];
  #running = false;

  /**
   * canAnimate()     czy w ogóle animować (widoczna karta, brak reduced-motion)
   * animate(update)  pokazuje jedną aktualizację; obietnica kończy się z animacją
   * show(updates)    pokazuje aktualizacje od razu, bez animacji
   * stop()           przerywa trwającą animację, przez co animate() się kończy
   */
  constructor(handlers) {
    this.#handlers = handlers;
  }

  /** Czy na ekranie jest starszy stan niż ostatni otrzymany. */
  get isBehind() {
    return this.#waiting.length > 0;
  }

  push(update) {
    this.#waiting.push(update);
    if (!this.#handlers.canAnimate() || this.#waiting.length > MAX_WAITING) {
      this.flush();
    } else {
      this.#run();
    }
  }

  /** Pomija animacje i pokazuje najnowszy stan. */
  flush() {
    const updates = this.#waiting;
    this.#waiting = [];
    this.#handlers.stop();
    if (updates.length > 0) this.#handlers.show(updates);
  }

  /** Porzuca wszystko, np. po wyjściu z pokoju. */
  clear() {
    this.#waiting = [];
    this.#handlers.stop();
  }

  async #run() {
    if (this.#running) return;
    this.#running = true;
    while (this.#waiting.length > 0) {
      try {
        await this.#handlers.animate(this.#waiting.shift());
      } catch (error) {
        // Błąd animacji nie może zatrzymać gry.
        console.error(error);
      }
    }
    this.#running = false;
  }
}
