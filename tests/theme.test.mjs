import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { THEME_KEY, readTheme, saveTheme, resolveTheme, createTheme } from '../src/theme.js';

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k), data };
}
function fakeWindow(prefersLight = false, storage = memoryStorage()) {
  const listeners = [];
  const media = { matches: prefersLight, addEventListener: (_t, fn) => listeners.push(fn) };
  const meta = { content: '#060b12', setAttribute(_n, v) { this.content = v; } };
  const doc = { documentElement: { dataset: {}, style: {} }, querySelector: () => meta };
  return { localStorage: storage, document: doc, meta, matchMedia: () => media,
    setSystem(light) { media.matches = light; listeners.forEach(fn => fn()); } };
}

test('theme choice is saved and read back, defaulting to system', () => {
  const s = memoryStorage();
  assert.equal(readTheme(s), 'system');
  assert.equal(saveTheme(s, 'light'), 'light');
  assert.equal(s.getItem(THEME_KEY), 'light');
  assert.equal(readTheme(s), 'light');
  saveTheme(s, 'dark');
  assert.equal(readTheme(s), 'dark');
  saveTheme(s, 'system');
  assert.equal(s.getItem(THEME_KEY), null);
  assert.equal(readTheme(s), 'system');
  assert.equal(readTheme(memoryStorage({ [THEME_KEY]: 'purple' })), 'system');
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.equal(readTheme(broken), 'system');
  assert.equal(saveTheme(broken, 'light'), 'light');
});

test('system follows the OS preference; light and dark override it', () => {
  assert.equal(resolveTheme('system', true), 'light');
  assert.equal(resolveTheme('system', false), 'dark');
  assert.equal(resolveTheme('dark', true), 'dark');
  assert.equal(resolveTheme('light', false), 'light');
});

test('switching applies immediately, survives a reload and tracks OS changes in system mode', () => {
  const storage = memoryStorage();
  const win = fakeWindow(false, storage);
  const theme = createTheme({ win });
  assert.equal(win.document.documentElement.dataset.theme, 'dark');
  win.setSystem(true);
  assert.equal(win.document.documentElement.dataset.theme, 'light');
  assert.equal(win.meta.content, '#eef2f6');
  theme.set('dark');
  assert.equal(win.document.documentElement.dataset.theme, 'dark');
  win.setSystem(false); win.setSystem(true);
  assert.equal(win.document.documentElement.dataset.theme, 'dark', 'an explicit choice ignores the OS');
  theme.set('light');
  const reloaded = fakeWindow(false, storage);
  const again = createTheme({ win: reloaded });
  assert.equal(again.choice, 'light');
  assert.equal(reloaded.document.documentElement.dataset.theme, 'light');
});

test('index.html applies the saved theme before first paint using the same storage key', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const inline = html.indexOf(`localStorage.getItem('${THEME_KEY}')`);
  assert.ok(inline > 0, 'inline theme script reads the theme key');
  assert.ok(inline < html.indexOf('<link rel="stylesheet"'), 'runs before the stylesheets');
});
