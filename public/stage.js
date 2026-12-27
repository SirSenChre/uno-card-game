// Scena animacji: uruchamia je, zasłania elementy i potrafi wszystko przerwać.
//
// Stan gry jest już narysowany, zanim ruszy animacja. Ruchome elementy żyją
// w osobnej warstwie, więc przerwanie w dowolnej chwili zostawia poprawny ekran.

// Na tyle długo, żeby element nie pojawił się przed końcem swojej animacji.
const HOLD_MS = 60_000;

export class Stage {
  #layer;
  #abort = new AbortController();
  #animations = new Set();
  #holds = new Map();

  constructor(layer) {
    this.#layer = layer;
  }

  /** Zaczyna nowe przedstawienie. Zwrócony sygnał mówi, czy je przerwano. */
  begin() {
    this.stop();
    this.#abort = new AbortController();
    return this.#abort.signal;
  }

  stop() {
    this.#abort.abort();
    for (const animation of this.#animations) animation.cancel();
    this.#animations.clear();
    this.#holds.clear();
    this.#layer.replaceChildren();
  }

  add(element) {
    this.#layer.append(element);
    return element;
  }

  /** Obietnica kończy się także po przerwaniu animacji. */
  run(element, keyframes, timing) {
    const animation = element.animate(keyframes, timing);
    return this.#track(animation);
  }

  /** Zasłania element do czasu release() albo stop(). */
  hold(element) {
    if (!element || this.#holds.has(element)) return;
    const animation = element.animate({ opacity: [0, 0] }, { duration: HOLD_MS });
    this.#holds.set(element, animation);
    this.#track(animation);
  }

  release(element) {
    this.#holds.get(element)?.cancel();
    this.#holds.delete(element);
  }

  #track(animation) {
    this.#animations.add(animation);
    return animation.finished.catch(() => {}).finally(() => this.#animations.delete(animation));
  }
}
