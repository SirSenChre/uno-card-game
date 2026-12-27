// Próba utworzenia pokoju lub dołączenia do niego.
//
// Gdy odpowiedź serwera zginie, nie wiadomo, czy miejsce powstało. Ponowienie
// z tym samym identyfikatorem pozwala serwerowi oddać to samo miejsce.
// Identyfikator działa jak hasło do miejsca: nie wolno go nikomu pokazywać.

const SENDS_PER_TRY = 2;

/** 128 losowych bitów. randomUUID nie działa po zwykłym HTTP w sieci lokalnej. */
function randomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export class SeatAttempt {
  #request;
  #isConnected;
  #key = null;
  #id = null;
  #unanswered = null;

  /** request(name, payload) rzuca błąd z code === 'no_reply', gdy nie ma odpowiedzi. */
  constructor(request, isConnected) {
    this.#request = request;
    this.#isConnected = isConnected;
  }

  /** Czy ostatnia próba została bez odpowiedzi, więc miejsce mogło powstać. */
  get isUnanswered() {
    return this.#unanswered !== null;
  }

  async enter(name, payload) {
    // Nowy identyfikator powstaje po sukcesie albo po zmianie nicku lub kodu.
    const key = JSON.stringify([name, payload]);
    if (key !== this.#key) {
      this.#key = key;
      this.#id = randomId();
    }

    for (let sends = 1; ; sends += 1) {
      try {
        const seat = await this.#request(name, { ...payload, attemptId: this.#id });
        this.reset();
        return seat;
      } catch (error) {
        const noReply = error.code === 'no_reply';
        if (noReply) this.#unanswered = [name, payload];
        // „offline” znaczy, że nic nie wysłano, więc wcześniejsza niewiadoma zostaje.
        else if (error.code !== 'offline') this.#unanswered = null;
        if (!noReply || sends === SENDS_PER_TRY || !this.#isConnected()) throw error;
      }
    }
  }

  /** Ponawia próbę, która została bez odpowiedzi. */
  repeat() {
    return this.enter(...this.#unanswered);
  }

  reset() {
    this.#key = null;
    this.#id = null;
    this.#unanswered = null;
  }
}
