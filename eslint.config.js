import js from '@eslint/js';

/** Nazwy globalne tylko do odczytu. */
const readonly = (...names) => Object.fromEntries(names.map((name) => [name, 'readonly']));

const SHARED = readonly('URL', 'clearTimeout', 'console', 'performance', 'setTimeout');

export default [
  js.configs.recommended,
  {
    name: 'uno/wspolne',
    rules: {
      // const { token, ...reszta } = gracz to sposób na pominięcie pola.
      'no-unused-vars': ['error', { ignoreRestSiblings: true }],
    },
  },
  {
    name: 'uno/node',
    files: ['*.js', 'test/**/*.js'],
    languageOptions: {
      globals: { ...SHARED, ...readonly('Buffer', 'Event', 'EventTarget', 'fetch', 'process') },
    },
  },
  {
    // Bez globalnych nazw Node: ten kod działa na telefonie.
    name: 'uno/przegladarka',
    files: ['public/**/*.js'],
    languageOptions: {
      globals: {
        ...SHARED,
        ...readonly(
          'AbortController', 'Element', 'Image', 'ResizeObserver', 'URLSearchParams',
          'confirm', 'crypto', 'document', 'getComputedStyle', 'history', 'innerHeight', 'innerWidth',
          'localStorage', 'location', 'matchMedia', 'navigator', 'setInterval', 'window',
        ),
      },
    },
  },
];
