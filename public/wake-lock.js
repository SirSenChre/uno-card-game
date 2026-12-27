// Nie pozwala ekranowi zgasnąć w trakcie partii (Screen Wake Lock).

export class WakeLock {
  #navigator;
  #document;
  #wanted = false;
  #requesting = false;
  #lock = null;

  constructor(navigator, document) {
    this.#navigator = navigator;
    this.#document = document;
    // Przeglądarka sama zwalnia blokadę, gdy strona jest ukryta.
    document.addEventListener('visibilitychange', () => this.#sync());
  }

  /** wanted: czy ekran ma się teraz świecić. Można wołać dowolnie często. */
  update(wanted) {
    if (wanted === this.#wanted) return;
    this.#wanted = wanted;
    this.#sync();
  }

  get #needed() {
    return this.#wanted && this.#document.visibilityState === 'visible';
  }

  async #sync() {
    if (!this.#needed) {
      const lock = this.#lock;
      this.#lock = null;
      // Blokada mogła już zostać zwolniona przez przeglądarkę.
      await lock?.release().catch(() => {});
      return;
    }
    // Bez HTTPS i w starszych przeglądarkach nie ma wakeLock.
    if (this.#lock || this.#requesting || !this.#navigator.wakeLock) return;
    this.#requesting = true;
    try {
      const lock = await this.#navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => {
        if (this.#lock === lock) this.#lock = null;
      });
      this.#lock = lock;
    } catch {
      // Odmowa, np. przy niskim stanie baterii: gra działa dalej bez blokady.
      return;
    } finally {
      this.#requesting = false;
    }
    // Partia mogła się skończyć, zanim przyszła zgoda.
    if (!this.#needed) await this.#sync();
  }
}
