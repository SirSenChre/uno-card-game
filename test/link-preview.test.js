import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { after, before, test } from 'node:test';
import { publicOrigin } from '../link-preview.js';
import { createGameServer } from '../server.js';

const TUNNEL = { host: 'losowe-slowa.trycloudflare.com', 'x-forwarded-proto': 'https' };
let server;

before(async () => {
  server = createGameServer();
  server.httpServer.listen(0, '127.0.0.1');
  await once(server.httpServer, 'listening');
});

after(() => server.close());

/** fetch nie pozwala zmienić nagłówka Host. */
async function get(path, headers) {
  const { port } = server.httpServer.address();
  const request = httpRequest({ host: '127.0.0.1', port, path, headers }).end();
  const [response] = await once(request, 'response');
  const body = Buffer.concat(await response.toArray()).toString();
  assert.equal(response.statusCode, 200);
  assert.match(response.headers['content-type'], /^text\/html/);
  const tags = Object.fromEntries([...body.matchAll(/<meta property="([^"]+)" content="([^"]*)">/g)]
    .map(([, property, content]) => [property, content]));
  return { body, tags };
}

const origin = (host, { proto, remoteAddress = '127.0.0.1' } = {}) => publicOrigin({
  socket: { remoteAddress }, headers: { host, 'x-forwarded-proto': proto },
});

test('podgląd ma tytuł, opis, adres i obrazek z adresu tunelu', async () => {
  for (const path of ['/', '/index.html']) {
    const { body, tags } = await get(path, TUNNEL);
    assert.ok(tags['og:title'] && tags['og:description']);
    assert.match(body, /<meta name="description" content="[^"]+">/);
    assert.equal(tags['og:url'], 'https://losowe-slowa.trycloudflare.com/');
    assert.equal(tags['og:image'], 'https://losowe-slowa.trycloudflare.com/og-image.png');
  }
});

test('obrazek to PNG 1200×630, a strona podaje te same wymiary', async () => {
  const png = await readFile(new URL('../public/og-image.png', import.meta.url));
  assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');
  const { tags } = await get('/', TUNNEL);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
  assert.deepEqual([tags['og:image:width'], tags['og:image:height']], ['1200', '630']);
});

test('podgląd nie zdradza, czy pokój istnieje ani kto w nim jest', async () => {
  const connection = { send() {}, replaced() {}, kicked() {} };
  const { room } = server.rooms.create('Tajny Nick', connection);
  const missing = room.code === 'AAAA' ? 'BBBB' : 'AAAA';
  const [real, fake] = await Promise.all([room.code, missing]
    .map((code) => get(`/?pokoj=${code}`, TUNNEL)));
  assert.equal(real.tags['og:url'], `https://${TUNNEL.host}/?pokoj=${room.code}`);
  assert.equal(real.body.replaceAll(room.code, 'KOD'), fake.body.replaceAll(missing, 'KOD'));
  assert.equal(real.body.includes('Tajny Nick'), false);
});

test('kod w złym formacie nie trafia na stronę', async () => {
  for (const query of ['?pokoj=%22%3E%3Cscript%3E', '?pokoj=0000', '?pokoj=AB23&pokoj=CD45', '?pokoj[a]=AB23']) {
    const { tags } = await get(`/${query}`, TUNNEL);
    assert.equal(tags['og:url'], `https://${TUNNEL.host}/`, query);
  }
  assert.equal((await get('/?pokoj=ab23', TUNNEL)).tags['og:url'], `https://${TUNNEL.host}/?pokoj=AB23`);
});

test('zły Host: strona działa, ale bez adresów w podglądzie', async () => {
  for (const host of ['x"><script>alert(1)</script>', 'a.pl/zla', 'ktos@a.pl', 'a.pl:99999', '-a.pl', 'a b']) {
    assert.equal(origin(host), null, host);
    const { body, tags } = await get('/', { host });
    assert.equal('og:url' in tags || 'og:image' in tags, false, host);
    assert.equal(body.includes(host), false, host);
  }
  assert.equal(origin(undefined), null);
  assert.equal(origin(''), null);
});

test('X-Forwarded-Proto liczy się tylko w połączeniu z localhost', () => {
  assert.equal(origin('a.pl', { proto: 'https' }), 'https://a.pl');
  assert.equal(origin('a.pl', { proto: 'https', remoteAddress: '192.168.1.5' }), 'http://a.pl');
  assert.equal(origin('a.pl', { proto: 'javascript' }), 'http://a.pl');
  assert.equal(origin('192.168.1.5:3000'), 'http://192.168.1.5:3000');
  assert.equal(origin('[::1]:3000'), 'http://[::1]:3000');
});
