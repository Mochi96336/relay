// 讀 data/ 底下的資料；同一份只讀一次。
const cache = new Map();
export function load(name) {
  if (!cache.has(name)) {
    const url = new URL(`../../data/${name}`, import.meta.url);
    cache.set(name, fetch(url).then((r) => {
      if (!r.ok) throw new Error(`讀不到 ${name}`);
      return r.json();
    }));
  }
  return cache.get(name);
}
export const loadAll = (...names) => Promise.all(names.map(load));

export const EVIDENCE = {
  run: '原始碼執行',
  replay: '規則重播',
  static: '原始碼查證',
  teaching: '示意',
  proposal: '提案',
};
export function evidenceTag(level, extra = '') {
  const span = document.createElement('span');
  span.className = 'evidence';
  span.dataset.level = level;
  span.textContent = EVIDENCE[level] + (extra ? `（${extra}）` : '');
  return span;
}
export const atlasHref = (id) => `atlas.html#${id}`;
export const mapHref = (cid) => `about.html#${cid}`;
