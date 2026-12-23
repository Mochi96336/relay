// 三頁之間的對照：總圖的七站 ↔ 一次錄音的幕 ↔ 機制圖譜的 ◇。
// 一次錄音每一幕連到哪幾題、從 scenes.js 的 ids／ask 推出來。
import { scenes, stations } from './scenes.js';
import { questions, legacyTarget } from './atlas-questions.js';

// ◇ 屬於第幾站；伴奏、聽眾和多數事件不屬於任何一站
const AT = {
  capture: ['A1', 'A2', 'A3', 'A4'],
  transport: ['A5', 'A6', 'A7', 'A8', 'A9', 'A10', 'A11', 'A12', 'A13'],
  measure: ['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'D12'],
  arbitrate: ['D10', 'D11'],
  read: ['A14'],
  mix: ['A15', 'C0', 'C1', 'C2'],
  take: ['C6', 'C7', 'E8', 'E9'],
};
const NUM = '①②③④⑤⑥⑦';
const byId = new Map(questions.map((q) => [q.id, q]));

// 一幕底下的追問：[文字, 題號]。同一題全篇只出現一次：有專屬問法（ask）的那一幕優先，
// 其次是只談這件事的那一幕（ids 最少；一樣少就取後面的，前面的幕通常只是先提到）。
const home = new Map(scenes.filter((s) => s.ask).map((s) => [s.ask[1], s.id]));
const askOnly = new Set(home.keys());
const spread = {};
for (const s of scenes) {
  const n = new Set((s.ids || []).map((id) => legacyTarget(id)?.q).filter(Boolean));
  for (const q of n) if (!askOnly.has(q) && n.size <= (spread[q] ?? 99)) { spread[q] = n.size; home.set(q, s.id); }
}
export const asksOf = (sceneId) => {
  const s = scenes.find((x) => x.id === sceneId);
  return [...home].filter(([, at]) => at === sceneId).map(([q]) => (s.ask?.[1] === q ? s.ask : [byId.get(q).q, q]));
};

// 一顆 ◇ 的站號和最貼近的那一幕：先看它的題目落在哪一幕，沒有題目的看下面這張表，再不然回到那一站的第一幕
const NEAR = { A3: 'c3', A4: 'c3', A9: 't5', A11: 't5', A12: 't5', B2: 'p1', C0: 'x3', C1: 'x3', C3: 'x4', C4: 'x4', C5: 'x4', D3: 'm3', D6: 'm6', D8: 'm7', D9: 'm7', E8: 'k1', E9: 'k1' };
export function placeOf(node) {
  const st = stations.find((x) => AT[x.id]?.includes(node));
  const own = st ? scenes.filter((s) => s.station === st.id) : [];
  const id = NEAR[node] || own.find((s) => asksOf(s.id).some(([, q]) => byId.get(q).node === node))?.id || own[0]?.id;
  return { station: st ? `${NUM[st.n - 1]} ${st.name}` : null, scene: id || null, title: scenes.find((s) => s.id === id)?.title || '' };
}
