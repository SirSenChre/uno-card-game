// Podgląd linku w komunikatorach (Open Graph). Tytuł i opis są w index.html,
// a tu powstają adresy, bo adres tunelu zmienia się przy każdym uruchomieniu.

import { isFromLocalhost } from './limits.js';
import { CODE_ALPHABET, CODE_LENGTH } from './rooms.js';

const PLACEHOLDER = '<!-- adresy podglądu linku -->';
const IMAGE_PATH = '/og-image.png';
const HOST_NAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;
const HOST_IPV6 = /^\[[0-9a-f:.]{2,45}\]$/i;
const HOST_AND_PORT = /^(.+?)(?::(\d{1,5}))?$/;
const ROOM_CODE = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (text) => text.replace(/[&<>"']/g, (char) => ESCAPES[char]);

/** Adres strony widziany przez gracza, np. https://slowa.trycloudflare.com, albo null. */
export function publicOrigin(request) {
  const [, name, port] = HOST_AND_PORT.exec(request.headers.host ?? '') ?? [];
  if (!name || !(HOST_NAME.test(name) || HOST_IPV6.test(name)) || Number(port ?? 0) > 65_535) return null;
  // Tunel łączy się z serwerem przez HTTP, a prawdziwy protokół podaje w nagłówku.
  const isHttps = isFromLocalhost(request) && request.headers['x-forwarded-proto'] === 'https';
  return `${isHttps ? 'https' : 'http'}://${request.headers.host}`;
}

/**
 * Wstawia do strony adres i obrazek podglądu. Kod pokoju jest tylko przepisany
 * z linku. Serwer nie sprawdza pokoju, więc podgląd nie zdradza, czy istnieje.
 */
export function withLinkPreview(html, request, code) {
  const origin = publicOrigin(request);
  if (!origin) return html;
  const room = typeof code === 'string' && ROOM_CODE.test(code.toUpperCase())
    ? `?pokoj=${code.toUpperCase()}` : '';
  const tags = { 'og:url': `${origin}/${room}`, 'og:image': `${origin}${IMAGE_PATH}` };
  return html.replace(PLACEHOLDER, () => Object.entries(tags)
    .map(([property, content]) => `<meta property="${property}" content="${escapeHtml(content)}">`)
    .join('\n  '));
}
