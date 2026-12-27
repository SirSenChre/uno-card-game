import { once } from 'node:events';
import { io } from 'socket.io-client';
import { createGameServer } from '../server.js';

const WAIT_MS = 3000;

/** Uruchamia serwer na wolnym porcie i sprząta wszystko po teście. */
export async function startServer(t, options) {
  const server = createGameServer(options);
  server.httpServer.listen(0, '127.0.0.1');
  await once(server.httpServer, 'listening');
  const url = `http://127.0.0.1:${server.httpServer.address().port}`;
  const clients = [];
  t.after(async () => {
    clients.forEach((client) => client.disconnect());
    await server.close();
  });
  /** Klient bez czekania na połączenie. address: adres podany przez cloudflared. */
  const open = (address) => {
    const client = new TestClient(url, address && { 'CF-Connecting-IP': address });
    clients.push(client);
    return client;
  };
  return {
    rooms: server.rooms,
    open,
    async connect(address) {
      const client = open(address);
      await once(client.socket, 'connect');
      return client;
    },
  };
}

export class TestClient {
  updates = [];
  replaced = false;
  kicked = false;
  #waiting = new Set();

  constructor(url, extraHeaders) {
    this.socket = io(url, {
      transports: ['websocket'], forceNew: true, reconnection: false, extraHeaders,
    });
    this.socket.on('update', (update) => {
      this.updates.push(update);
      this.#notify();
    });
    this.socket.on('session_replaced', () => {
      this.replaced = true;
      this.#notify();
    });
    this.socket.on('kicked', () => {
      this.kicked = true;
      this.#notify();
    });
  }

  get state() {
    return this.updates.at(-1)?.state;
  }

  get events() {
    return this.updates.flatMap(({ events }) => events);
  }

  send(name, payload = {}) {
    return this.socket.timeout(WAIT_MS).emitWithAck(name, payload);
  }

  async ok(name, payload) {
    const response = await this.send(name, payload);
    if (!response.ok) throw new Error(`${name}: ${response.code}`);
    return response;
  }

  /** Czeka, aż warunek będzie spełniony. */
  until(condition, description = condition.toString()) {
    if (condition(this)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const check = () => {
        if (!condition(this)) return;
        clearTimeout(timer);
        this.#waiting.delete(check);
        resolve();
      };
      const timer = setTimeout(() => {
        this.#waiting.delete(check);
        reject(new Error(`Nie doczekano się: ${description}`));
      }, WAIT_MS);
      this.#waiting.add(check);
    });
  }

  untilEvent(type) {
    return this.until(({ events }) => events.some((event) => event.type === type), type);
  }

  disconnect() {
    this.socket.disconnect();
  }

  #notify() {
    for (const check of [...this.#waiting]) check();
  }
}
