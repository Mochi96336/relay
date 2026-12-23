// 附錄：證據等級、資料流程、名詞、常數表、原始碼版本。數字一律從 data/ 讀。
import { loadAll, EVIDENCE, evidenceTag } from './lib/data.js';
import { scenes, stations } from '../data/scenes.js';
import { groups } from '../data/question-index.js';
import { mainline } from './map-layouts.js';

const [model, snap, mods, idx, consts] = await loadAll('components.json', 'relay-snapshot.json', 'modules.json', 'about-index.json', 'constants.json');
const { sourceCounts: sum, replay } = idx;
const $ = (id) => document.getElementById(id);
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (v == null) continue; if (k === 'class') e.className = v; else e.setAttribute(k, v); }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
};
const REPO = `https://github.com/${snap.repo}`;

// ── 證據等級 ───────────────────────────────────
const MEANING = {
  run: ['Relay 原始碼裡的函式，拿合成聲音實際跑過，圖上的曲線和數字是它的輸出。', '例：提示音的相關曲線、內容校準拒絕規律的歌、缺音補償的波形。'],
  replay: ['照原始碼的規則，在本機重寫一份簡化版重播。規則對，但不是原本那段程式在跑。', '機制圖譜中沿用自舊版查證的內容。'],
  static: ['讀原始碼確認的行為與常數，沒有執行。', '例：600 ms 的等待、每秒 25 次補送、讀取頭的安全距離。'],
  teaching: ['為了說明而畫的構圖與整數，形狀與方向正確，數字不是量到的。', '例：245 − 130 + 80 = 195 ms、序幕的兩個播放器差。'],
  proposal: ['Relay 還沒有、本站提議的做法。', '目前沒有用到。'],
};
const used = (lv) => scenes.filter((s) => s.evidence === lv).length;
$('levels').append(...Object.keys(EVIDENCE).flatMap((lv) => [
  h('dt', {}, evidenceTag(lv)),
  h('dd', {}, MEANING[lv][0], h('small', {}, `${MEANING[lv][1]}　主線 ${used(lv)} 幕。`)),
]));

// ── 資料流程 ─────────────────────────────────────
const nMerged = snap.merged.length; const nPrs = snap.prs.length;
const steps = [
  ['整合最新的 PR', 'scripts/integrate-prs.mjs',
    `從 GitHub 取 main 和所有開放中的 PR（${nPrs} 個），把位在最上層的 ${nMerged} 個依序合進 main。合併時衝突的檔案（${snap.unionResolved.map((u) => `#${u.pr}`).join('、') || '無'}）以兩邊都保留的方式處理並記下。`, 'data/relay-snapshot.json'],
  ['把檔案分到各部分', 'scripts/scan-relay.mjs',
    `${Object.values(mods.counts).reduce((a, c) => a + c.files, 0)} 個檔案，依路徑規則歸入附錄列出的 ${Object.keys(mods.counts).length} 個部分；沒有分到的 ${mods.unassigned.length} 個，重複分到的 ${mods.claimedTwice.length} 個。`, 'data/modules.json'],
  ['整理機制卡', 'scripts/build-mechanisms.mjs',
    `舊版考證留下的 ${idx.mechanisms.filter((m) => !m.added).length} 個機制（幾乎都在同步主線），整理成同一種卡的格式；再讀原始碼補上其餘元件的 ${idx.mechanisms.filter((m) => m.added).length} 個（data/mechanism-extra.json），共 ${idx.mechanisms.length} 個。每張都有白話說明（data/mechanism-explain.json）。`, 'data/mechanisms.json'],
  ['對照最新原始碼', 'scripts/check-sources.mjs',
    `每張卡引用的那段原始碼，到最新整合版裡找：相同 ${sum.same ?? '—'}、只是移動 ${sum.moved ?? '—'}、內容改過 ${sum.changed ?? '—'}。改過的卡已重讀並改寫（data/mechanism-review.json）。`, 'data/sources.json'],
  ['跑 Relay 的函式', 'scripts/replay.mjs',
    `用合成的歌和人聲呼叫 Relay 的函式，存下曲線、數字和可以聽的聲音；同時從原始碼抓 ${Object.keys(consts).length} 個常數。`, 'data/replay.json · data/constants.json · audio/*.wav'],
];
$('pipeline').append(...steps.map(([t, file, p, out]) => h('li', {}, h('b', {}, t), h('code', {}, file), h('p', {}, p), h('span', { class: 'out' }, `→ ${out}`))));

// ── 實際跑過的函式 ────────────────────────────────
const fns = [
  ['generateProbeReference', 'calibration-probe.ts', '產生提示音'],
  ['locateProbe', 'calibration-probe.ts', `在錄音裡找提示音（放在 ${replay.probeTrueMs} ms，找到 ${replay.probeFoundMs} ms）`],
  ['weakestNoteStart', 'calibration-probe.ts', '三個音是否都在那裡起音'],
  ['analyzeTimingCalibration', 'timing-calibration.ts', `用歌曲本身量延遲（設定 ${replay.contentTrueMs} ms，量到 ${replay.contentFoundMs} ms）`],
  ['concealGap', 'mic-track.ts', `補 ${replay.gapMs} ms 的缺口`],
  ['VoiceReverb', 'voice-reverb.ts', '殘響'],
];
$('fns').append(...fns.map(([f, file, what]) => h('li', {}, h('code', {}, f), h('span', {}, `${file}　${what}`))));

// ── 20 個部分：依地點排，每個可以點開 ─────────────────
const part = new Map(model.components.map((c) => [c.id, c]));
const partLink = (id) => h('a', { href: `#${id}` }, part.get(id).name);
const flowName = new Map(model.flows.map((f) => [f.id, f.name]));
const flowRow = (e, id) => h('li', {}, partLink(id), h('span', {}, `${e.label}（${flowName.get(e.flow)}${e.air ? '，經過空氣' : ''}）`));
const list = (title, items) => (items.length ? [h('h4', {}, title), h('ul', {}, items)] : []);
$('parts-n').textContent = model.components.length;
$('partList').append(...model.venues.flatMap((v) => [h('h3', {}, v.name), ...model.components.filter((c) => c.venue === v.id).map((c) => {
  const mine = idx.mechanisms.filter((m) => m.component === c.id), asks = groups.filter((g) => mine.some((m) => g.ids.includes(m.id)));
  const n = mainline.numbers[c.id], st = n && stations.find((t) => t.n === String(n)), first = st && scenes.find((x) => x.station === st.id), size = mods.counts[c.id];
  return h('details', { id: c.id },
    h('summary', {}, h('b', {}, c.name), h('span', {}, c.plain)),
    ...list('收進', model.edges.filter((e) => e.to === c.id).map((e) => flowRow(e, e.from))),
    ...list('送出', model.edges.filter((e) => e.from === c.id).map((e) => flowRow(e, e.to))),
    ...list('繼續看', [first && h('li', {}, h('a', { href: `story.html#${first.id}` }, `一次錄音：第 ${n} 站「${st.name}」`)),
      ...asks.slice(0, 3).map((g) => h('li', {}, h('a', { href: `atlas.html#${g.id}` }, g.q))),
      ...model.boundaries.filter((b) => b.at.includes(c.id)).map((b) => h('li', {}, h('a', { href: `#boundary-${b.n}` }, `邊界 ${b.n}：${b.title}`)))].filter(Boolean)),
    h('details', { class: 'files' }, h('summary', {}, `程式：${size.files} 個檔案，共 ${size.lines.toLocaleString()} 行${c.tech ? `，原始碼裡叫 ${c.tech}` : ''}`),
      h('ul', {}, (mods.components[c.id] || []).map((x) => h('li', {}, h('a', { href: `${REPO}/blob/${snap.mainCommit}/${x.file}`, target: '_blank', rel: 'noopener' }, x.file), ` ${x.lines}`)))));
})]));
$('boundList').append(...model.boundaries.map((b) => h('li', { id: `boundary-${b.n}` }, h('b', {}, b.title), h('p', {}, b.plain),
  h('p', { class: 'at' }, ...(b.at.length ? ['在：', ...b.at.flatMap((id, i) => [i ? '、' : null, partLink(id)])] : ['講的是測試放哪裡，不屬於某個部分。'])))));

// ── 名詞 ─────────────────────────────────────────
const GLOSS = [
  ['點', 'sample', '聲音的最小單位。每秒 48,000 個，每個點是那一刻麥克風振膜的位置。'],
  ['封包', 'packet', '20 ms 的聲音（960 個點）裝成一包，從手機送到主機。帶著序號和位置。'],
  ['Robot', '', '另一台播同一首歌的機器，錄下乾淨的伴奏送給主機。'],
  ['主機', 'host', '收齊人聲和伴奏、對齊、混音、送給聽眾、錄音的伺服器。'],
  ['房間時間軸', 'room timeline', '主機上的共同時間。每條聲音的點，都放回這條軸上它該在的位置。'],
  ['最前端', 'frontier', '某條聲音目前送到的最新一點。讀取頭不能讀超過它。'],
  ['讀取頭', 'read head', '混音時，從人聲時間軸上讀出聲音的位置。Relay 用它把人聲往前讀，對上伴奏。'],
  ['提示音', 'probe / chime', 'Do、Mi、Sol 三個高音，間隔不等。播出再錄回來，用來量聲音走了多久。'],
  ['校準', 'calibration', '量出人聲要往前讀多少。有提示音、歌曲本身、播放器位置三種量法。'],
  ['慢慢走', 'walk', '差一點時，讀取頭每秒多走或少走 2 ms，聽不出來。'],
  ['跳', 'jump', '差很多時，等安靜的時候一次移過去，前後交叉淡化 5 ms。'],
  ['補值', 'concealment', '聲音沒送到時，用前面的聲音推估接下去，並標記為缺過。'],
  ['錄音', 'Take', '一次錄下的檔案：混好的一份，加上分開的人聲和伴奏，附品質報告。'],
];
$('gloss').append(...GLOSS.flatMap(([zh, en, d]) => [h('dt', {}, zh, en ? h('small', {}, en) : null), h('dd', {}, d)]));

// ── 常數表 ───────────────────────────────────────
const tb = $('consts').querySelector('tbody');
for (const [, c] of Object.entries(consts)) {
  tb.append(h('tr', {},
    h('td', {}, c.plain),
    h('td', { class: 'v' }, c.value ? String(c.value).replace(/(\d)_(\d)/g, '$1,$2') : '—'),
    h('td', { class: 's' }, c.url ? h('a', { href: c.url, target: '_blank', rel: 'noopener' }, `${c.path}:${c.line}`) : `${c.path}:${c.line}`, c.pr ? h('span', { class: 'pr' }, `#${c.pr}`) : null)));
}

// ── 版本 ─────────────────────────────────────────
$('ver').append(
  'main ', h('a', { href: `${REPO}/commit/${snap.mainCommit}`, target: '_blank', rel: 'noopener' }, h('code', {}, snap.mainCommit.slice(0, 7))),
  ...(nPrs ? [`，加上 ${nMerged} 個開放中的 PR（另有 ${nPrs - nMerged} 個 PR 疊在它們底下，一併包含），整合為 `, h('code', {}, snap.latestCommit.slice(0, 7))]
    : ['（讀取時沒有開放中的 PR）']),
  `。整合時間 ${new Date(snap.generatedAt).toLocaleDateString('zh-TW')}。`);
const union = new Set(snap.unionResolved.map((u) => u.pr));
$('prs').append(...[...snap.prs].sort((a, b) => b.number - a.number).map((p) => h('li', {},
  h('a', { href: `${REPO}/pull/${p.number}`, target: '_blank', rel: 'noopener' }, h('span', { class: 'n' }, `#${p.number}`), p.title),
  union.has(p.number) ? h('span', { class: 'tag' }, '合併時有衝突') : null)));
$('foot').textContent = 'Relay 圖解是 Relay 的說明網站；Relay 本身的原始碼在 GitHub。';

// 網址指到某個部分或邊界：內容是程式畫的，畫好後再打開、捲過去
function locate() {
  const t = location.hash.length > 1 && document.getElementById(decodeURIComponent(location.hash.slice(1)));
  if (!t) return;
  if (t.tagName === 'DETAILS') t.open = true;
  t.scrollIntoView();
}
locate(); document.fonts?.ready.then(locate);
addEventListener('hashchange', locate);
