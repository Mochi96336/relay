// With the browser's site data blocked, merely reading localStorage or
// sessionStorage throws (Chromium: SecurityError), and every script that
// keeps something there (the language, who this person is, the playback
// transport) would stop before it starts. Here, before any of them, a
// storage that cannot be used is replaced for this page by one in memory:
// the page works, and forgets on reload, as blocking site data asks.
(() => {
  for (const name of ['localStorage', 'sessionStorage']) {
    try {
      const storage = window[name];
      storage.setItem('relay.storage-probe', '1');
      storage.removeItem('relay.storage-probe');
      continue;
    } catch {}
    const items = new Map();
    const memory = {
      get length() { return items.size; },
      key: (index) => [...items.keys()][index] ?? null,
      getItem: (key) => (items.has(String(key)) ? items.get(String(key)) : null),
      setItem: (key, value) => { items.set(String(key), String(value)); },
      removeItem: (key) => { items.delete(String(key)); },
      clear: () => { items.clear(); },
    };
    try {
      Object.defineProperty(window, name, { value: memory, configurable: true, enumerable: true });
    } catch {}
  }
})();
