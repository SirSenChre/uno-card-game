import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { CARD_BACK_IMAGE, allCardFaces, cardImage } from '../public/cards.js';
import { createGameServer } from '../server.js';

let server;
let baseUrl;

before(async () => {
  server = createGameServer();
  server.httpServer.listen(0, '127.0.0.1');
  await once(server.httpServer, 'listening');
  baseUrl = `http://127.0.0.1:${server.httpServer.address().port}`;
});

after(() => server.close());

test('serwer udostępnia strony HTML', async () => {
  for (const path of ['/', '/preview.html']) {
    const response = await fetch(baseUrl + path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('content-type'), /^text\/html/);
    await response.arrayBuffer();
  }
});

test('serwer wysyła grafiki z poprawnym typem', async () => {
  const types = { jpg: 'image/jpeg', png: 'image/png', svg: 'image/svg+xml' };

  await Promise.all([...allCardFaces().map(cardImage), CARD_BACK_IMAGE].map(async (path) => {
    const response = await fetch(baseUrl + path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('content-type'), types[path.split('.').pop()], path);
    assert.match(response.headers.get('cache-control'), /max-age=86400/);
    await response.arrayBuffer();
  }));
});

test('serwer nie udostępnia plików spoza public', async () => {
  for (const path of ['/server.js', '/package.json', '/..%2fpackage.json']) {
    const response = await fetch(baseUrl + path);
    assert.notEqual(response.status, 200, path);
    await response.arrayBuffer();
  }
});
