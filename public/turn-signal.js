// Sygnał „Twoja kolej”: krótka wibracja i cichy dźwięk.

const VIBRATION_MS = 120;
const VOLUME = 0.12;
// Dwa krótkie tony: częstotliwość w Hz i początek w sekundach.
const NOTES = [[660, 0], [880, 0.13]];
const NOTE_SECONDS = 0.18;

const isMyTurn = (state) =>
  state?.phase === 'playing' && state.game.currentPlayerId === state.playerId;

/**
 * Czy między dwoma stanami zaczęła się moja tura. Pierwszy stan po odświeżeniu
 * strony nie ma poprzedniego, więc nie daje sygnału.
 */
export function startsMyTurn(before, after) {
  return before !== null && !isMyTurn(before) && isMyTurn(after);
}

/**
 * Czy zasygnalizować turę po pokazaniu kilku stanów naraz: moja tura musiała
 * się w nich zacząć i nadal trwać.
 */
export function shouldSignal(before, states) {
  let started = false;
  let previous = before;
  for (const state of states) {
    started = startsMyTurn(previous, state) || (started && isMyTurn(state));
    previous = state;
  }
  return started;
}

export class TurnSignal {
  #window;
  #audio = null;

  constructor(window) {
    this.#window = window;
  }

  /** Wołane przy dotknięciu ekranu, bo tylko wtedy iPhone pozwala włączyć dźwięk. */
  unlock() {
    try {
      const { AudioContext } = this.#window;
      if (!this.#audio && AudioContext) this.#audio = new AudioContext();
      // Dźwięk bywa wstrzymywany po przełączeniu aplikacji.
      if (this.#audio && this.#audio.state !== 'running') this.#audio.resume().catch(() => {});
    } catch {
      // Bez dźwięku też da się grać.
    }
  }

  play() {
    try {
      // iPhone nie obsługuje wibracji w przeglądarce.
      this.#window.navigator.vibrate?.(VIBRATION_MS);
      // Wstrzymany kontekst odegrałby dźwięk dopiero po odblokowaniu, czyli za późno.
      if (this.#audio?.state === 'running') this.#beep(this.#audio);
    } catch {
      // Jak wyżej.
    }
  }

  #beep(audio) {
    for (const [frequency, delay] of NOTES) {
      const start = audio.currentTime + delay;
      const end = start + NOTE_SECONDS;
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.frequency.value = frequency;
      // Łagodny początek i koniec, bez trzasków.
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(VOLUME, start + 0.02);
      gain.gain.linearRampToValueAtTime(0, end);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(start);
      oscillator.stop(end);
    }
  }
}
