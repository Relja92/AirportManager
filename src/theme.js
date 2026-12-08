// Light / dark / system appearance. The choice is a UI preference only and never touches saved games.
// index.html runs a tiny copy of applyTheme before first paint so the page doesn't flash dark.
export const THEME_KEY = 'airport-manager-theme';
export const THEMES = ['system', 'light', 'dark'];
const META_COLOR = { light: '#eef2f6', dark: '#060b12' };

export function readTheme(storage) {
  try { const v = storage?.getItem(THEME_KEY); return THEMES.includes(v) ? v : 'system'; } catch { return 'system'; }
}

export function saveTheme(storage, choice) {
  const v = THEMES.includes(choice) ? choice : 'system';
  try { if (v === 'system') storage?.removeItem(THEME_KEY); else storage?.setItem(THEME_KEY, v); } catch { /* ignore */ }
  return v;
}

export function resolveTheme(choice, prefersLight) {
  return choice === 'light' || choice === 'dark' ? choice : prefersLight ? 'light' : 'dark';
}

export function createTheme({ win = globalThis.window, storage = win?.localStorage, doc = win?.document } = {}) {
  const media = win?.matchMedia?.('(prefers-color-scheme: light)');
  let choice = readTheme(storage);
  const apply = () => {
    const theme = resolveTheme(choice, media?.matches);
    const root = doc?.documentElement;
    if (root) { root.dataset.theme = theme; root.style.colorScheme = theme; }
    doc?.querySelector?.('meta[name="theme-color"]')?.setAttribute('content', META_COLOR[theme]);
    return theme;
  };
  media?.addEventListener?.('change', () => { if (choice === 'system') apply(); });
  apply();
  return {
    get choice() { return choice; },
    get current() { return resolveTheme(choice, media?.matches); },
    set(next) { choice = saveTheme(storage, next); return apply(); },
  };
}
