// 深淺兩版：先看讀者選過什麼，沒選過就跟系統。放在 <head> 裡同步執行，避免先閃一下另一版。
(() => {
  const KEY = 'relay-theme', root = document.documentElement, mq = matchMedia('(prefers-color-scheme: light)');
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch { /* 無痕模式 */ }
  const asked = new URLSearchParams(location.search).get('theme');
  let picked = ['light', 'dark'].includes(asked) ? asked : saved;
  let btn = null;
  const now = () => picked || (mq.matches ? 'light' : 'dark');
  function apply() {
    const t = now();
    root.dataset.theme = t;
    if (btn) { const s = t === 'light' ? '換成深色' : '換成淺色'; btn.setAttribute('aria-label', s); btn.title = s; }
  }
  apply();
  mq.addEventListener('change', apply);
  addEventListener('storage', (e) => { if (e.key === KEY) { picked = e.newValue; apply(); } });
  document.addEventListener('DOMContentLoaded', () => {
    const nav = document.querySelector('.site-nav');
    if (!nav) return;
    btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'theme-btn';
    btn.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10 2a8 8 0 0 1 0 16z" fill="currentColor"/></svg>';
    btn.addEventListener('click', () => {
      picked = now() === 'light' ? 'dark' : 'light';
      try { localStorage.setItem(KEY, picked); } catch { /* 無痕模式 */ }
      apply();
    });
    nav.append(btn);
    apply();
  });
})();
