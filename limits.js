// Ochrona serwera przed nadużyciami: limity na połączenie i na adres IP.
// Bez Socket.IO, a zegar można podmienić w testach.

import { isIP } from 'node:net';
import { GameError } from './game.js';

export const DEFAULT_LIMITS = {
  // Żądania z jednego połączenia: seria, a potem stałe tempo.
  requestBurst: 20,
  requestsPerSecond: 10,
  // Próby wejścia do nieistniejących pokoi z jednego adresu, czyli zgadywanie kodów.
  maxFailedEntries: 20,
  failedEntriesWindowMs: 60_000,
  // Nowe pokoje z jednego adresu.
  maxNewRooms: 10,
  newRoomsWindowMs: 10 * 60_000,
  // Jednoczesne połączenia z jednego adresu. Domownicy mają wspólny.
  maxConnectionsPerAddress: 40,
};

const now = () => performance.now();

export function tooManyRequests() {
  return new GameError('too_many_requests', 'Za dużo prób. Poczekaj chwilę i spróbuj ponownie.');
}

/** Pozwala na serię żądań, a potem na stałe tempo. */
export class RequestBucket {
  #burst;
  #perMs;
  #now;
  #tokens;
  #updatedAt;

  constructor({ requestBurst, requestsPerSecond }, clock = now) {
    this.#burst = requestBurst;
    this.#perMs = requestsPerSecond / 1000;
    this.#now = clock;
    this.#tokens = requestBurst;
    this.#updatedAt = clock();
  }

  /** Zużywa jedno żądanie. Zwraca false, gdy limit jest wyczerpany. */
  take() {
    const time = this.#now();
    this.#tokens = Math.min(this.#burst, this.#tokens + (time - this.#updatedAt) * this.#perMs);
    this.#updatedAt = time;
    if (this.#tokens < 1) return false;
    this.#tokens -= 1;
    return true;
  }
}

/** Liczy zdarzenia każdego klucza w ostatnich windowMs milisekundach. */
export class WindowCounter {
  #max;
  #windowMs;
  #now;
  // klucz -> godziny zdarzeń, najwyżej #max najnowszych
  #times = new Map();
  #sweptAt;

  constructor(max, windowMs, clock = now) {
    this.#max = max;
    this.#windowMs = windowMs;
    this.#now = clock;
    this.#sweptAt = clock();
  }

  /** Liczba zapamiętanych kluczy. */
  get size() {
    return this.#times.size;
  }

  isFull(key) {
    return this.#recent(key).length >= this.#max;
  }

  add(key) {
    this.#sweep();
    this.#times.set(key, [...this.#recent(key), this.#now()].slice(-this.#max));
  }

  #recent(key) {
    const since = this.#now() - this.#windowMs;
    return (this.#times.get(key) ?? []).filter((time) => time > since);
  }

  /** Raz na okno usuwa wygasłe wpisy, żeby pamięć nie rosła bez końca. */
  #sweep() {
    if (this.#now() - this.#sweptAt < this.#windowMs) return;
    this.#sweptAt = this.#now();
    for (const key of this.#times.keys()) {
      if (this.#recent(key).length === 0) this.#times.delete(key);
    }
  }
}

/** Liczy to, co trwa teraz, np. otwarte połączenia. Klucz znika razem z ostatnim. */
export class ActiveCounter {
  #max;
  #counts = new Map();

  constructor(max) {
    this.#max = max;
  }

  get size() {
    return this.#counts.size;
  }

  isFull(key) {
    return (this.#counts.get(key) ?? 0) >= this.#max;
  }

  add(key) {
    this.#counts.set(key, (this.#counts.get(key) ?? 0) + 1);
  }

  remove(key) {
    const count = (this.#counts.get(key) ?? 0) - 1;
    if (count > 0) this.#counts.set(key, count);
    else this.#counts.delete(key);
  }
}

/** Czy żądanie przyszło z tego komputera, czyli także przez tunel cloudflared. */
export function isFromLocalhost(request) {
  const address = plainAddress(request.socket.remoteAddress);
  return address === '::1' || (isIP(address) === 4 && address.startsWith('127.'));
}

/**
 * Klucz adresu klienta do limitów. Nagłówek może podać każdy, więc wierzymy mu
 * tylko wtedy, gdy połączenie przychodzi od cloudflared na tym komputerze.
 */
export function clientAddress(request) {
  const header = plainAddress(request.headers['cf-connecting-ip']);
  const address = isIP(header) && isFromLocalhost(request)
    ? header
    : plainAddress(request.socket.remoteAddress);
  return isIP(address) === 6 ? network64(address) : address;
}

/** Adres bez strefy; IPv4 zapisany jako IPv6 (::ffff:1.2.3.4) wraca do zwykłej postaci. */
function plainAddress(value) {
  const address = String(value ?? '').trim().replace(/%.*$/, '');
  if (isIP(address) !== 6) return address;
  const groups = ipv6Groups(address);
  if (groups.slice(0, 5).some((group) => group !== 0) || groups[5] !== 0xffff) return address;
  return groups.slice(6).flatMap((group) => [group >> 8, group & 0xff]).join('.');
}

/** Jedno łącze domowe ma zwykle całą sieć /64, więc pojedyncze adresy nic nie znaczą. */
function network64(address) {
  const groups = ipv6Groups(address).slice(0, 4);
  return `${groups.map((group) => group.toString(16)).join(':')}::/64`;
}

/** Osiem liczb adresu IPv6. URL sprowadza każdy zapis do jednej, skróconej postaci. */
function ipv6Groups(address) {
  const [start, end] = new URL(`http://[${address}]`).hostname.slice(1, -1).split('::');
  const parse = (part) => (part ? part.split(':').map((group) => parseInt(group, 16)) : []);
  const head = parse(start);
  const tail = parse(end);
  return [...head, ...Array(8 - head.length - tail.length).fill(0), ...tail];
}
