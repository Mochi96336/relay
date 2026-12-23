// 試做段落每顆 ◇ 展開後的一張圖。顏色只用來源色與墨色；缺失用斜紋，不用紅。
import { el, g, text } from './lib/svg.js';

const svgOf = (w, hgt, label) => el('svg', { viewBox: `0 0 ${w} ${hgt}`, role: 'img', 'aria-label': label, class: 'fg' });
const T = (x, y, s, cls = 'f-ink2 fg-t', extra = {}) => text(x, y, s, { className: cls, ...extra });
const hatchDef = (id) => el('defs', {}, [el('pattern', { id, width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, [
  el('line', { x1: 0, y1: 0, x2: 0, y2: 6, className: 's-ink3', 'stroke-width': 1.3 })])]);
const arrowDef = (id) => el('marker', { id, viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse' }, [
  el('path', { d: 'M1,1 L9,5 L1,9', fill: 'none', stroke: 'context-stroke', 'stroke-width': 1.6, 'stroke-linecap': 'round' })]);
// 一包：細長條，上面寫序號
const pkt = (x, y, w, label, cls = 'voice', extra = {}) => g({}, [
  el('rect', { x, y, width: w, height: 22, rx: 3, className: cls === 'voice' ? 'f-voice' : cls === 'ghost' ? 'f-layer2' : 'f-layer3', ...extra }),
  T(x + w / 2, y + 15, label, cls === 'voice' ? 'fg-pk' : 'f-ink2 fg-t', { 'text-anchor': 'middle' }),
]);
const cross = (x, y) => el('path', { d: `M${x - 5} ${y - 5}l10 10M${x + 5} ${y - 5}l-10 10`, className: 's-ink2', 'stroke-width': 1.6 });

const F = {
  A5() {
    const s = svgOf(640, 190, '一包的欄位：來源、收音世代、序號、位置、聲音。來源或世代不符、解不開的包在驗收時停下。');
    const fields = [['來源', 'mic'], ['收音世代', '7'], ['序號', '43'], ['位置', '1920'], ['聲音', '960 個樣本']];
    let x = 20;
    const ws = [70, 90, 70, 80, 200];
    fields.forEach(([k, v], i) => {
      s.append(el('rect', { x, y: 34, width: ws[i] - 4, height: 34, rx: 3, className: i === 4 ? 'f-voice' : 'f-layer2' }));
      s.append(T(x + 8, 26, k, 'f-ink3 fg-k'), T(x + 8, 56, v, i === 4 ? 'fg-pk' : 'f-ink fg-t'));
      x += ws[i];
    });
    s.append(el('path', { d: `M${x + 6} 51h60`, className: 's-voice', 'stroke-width': 2, 'marker-end': 'url(#a5a)' }), T(x + 72, 55, '排順序'));
    s.append(el('defs', {}, [arrowDef('a5a')]));
    const bad = [['收音世代 6', '上一段收音的包'], ['來源 backing', '不是人聲'], ['解不開', '格式錯']];
    bad.forEach(([a, b], i) => {
      const bx = 20 + i * 190;
      s.append(el('rect', { x: bx, y: 112, width: 120, height: 26, rx: 3, className: 'f-layer2' }), T(bx + 10, 130, a, 'f-ink2 fg-t'), cross(bx + 136, 125), T(bx, 160, b, 'f-ink3 fg-k'));
    });
    s.append(T(20, 98, '在這裡停下的包', 'f-ink3 fg-k'));
    return s;
  },
  A6() {
    const s = svgOf(640, 180, '舊接收器的狀態交給新接收器：下一包應有的序號、暫存包、已判定的紀錄。');
    s.append(el('defs', {}, [arrowDef('a6a')]));
    s.append(T(20, 30, '舊接收器（連線斷了）', 'f-ink3 fg-k'));
    s.append(T(20, 60, '下一包應有 43'), pkt(150, 44, 40, '44'), pkt(194, 44, 40, '45'), T(250, 60, '暫存中', 'f-ink3 fg-k'), T(320, 60, '41、42 已交出', 'f-ink3 fg-k'));
    s.append(el('path', { d: 'M110 74v34', className: 's-ink2', 'stroke-width': 1.4, 'marker-end': 'url(#a6a)' }));
    s.append(T(122, 96, '15 秒內、同來源同世代、位置沒倒退、序號往前不超過 256 包 → 接續', 'f-ink2 fg-t'));
    s.append(T(20, 134, '新接收器', 'f-ink3 fg-k'));
    s.append(T(20, 164, '下一包應有 43'), pkt(150, 148, 40, '44'), pkt(194, 148, 40, '45'), T(250, 164, '照樣在等 43，不會多出一個洞', 'f-ink2 fg-t'));
    return s;
  },
  A7() {
    const s = svgOf(640, 170, '序號數線：43 是下一包，直接交出；比它小的已經過去；比它大的先暫存；跳太遠的要等下一包確認。');
    const x0 = 30, dx = 44, y = 70;
    s.append(el('line', { x1: x0 - 10, y1: y, x2: 610, y2: y, className: 's-line', 'stroke-width': 1 }));
    for (let i = 0; i <= 8; i++) {
      const n = 39 + i, x = x0 + i * dx;
      const isNext = n === 43;
      if (n < 43) s.append(pkt(x - 18, y - 11, 36, String(n), 'ghost'));
      else if (isNext) s.append(pkt(x - 18, y - 11, 36, '43'));
      else s.append(el('rect', { x: x - 18, y: y - 11, width: 36, height: 22, rx: 3, className: 's-voice', fill: 'none', 'stroke-width': 1.2, 'stroke-dasharray': '3 3' }), T(x, y + 4, String(n), 'f-ink2 fg-t', { 'text-anchor': 'middle' }));
    }
    s.append(el('path', { d: `M${x0 + 4 * dx + 40} ${y}h70`, className: 's-ink3', 'stroke-width': 1, 'stroke-dasharray': '2 4' }), T(x0 + 4 * dx + 130, y + 4, '… 往前 256 包', 'f-ink3 fg-k'));
    s.append(el('path', { d: `M${x0 + 4 * dx + 260} ${y - 12}l8 24M${x0 + 4 * dx + 268} ${y - 12}l8 24`, className: 's-ink3', 'stroke-width': 1.2 }));
    s.append(T(x0 + 4 * dx + 290, y + 4, '跳太遠', 'f-ink2 fg-t'));
    const brace = (a, b, t, sub, yy = 108) => { s.append(el('path', { d: `M${a} ${yy}v6H${b}v-6`, className: 's-ink3', 'stroke-width': 1, fill: 'none' }), T(a, yy + 26, t, 'f-ink fg-t'), T(a, yy + 44, sub, 'f-ink3 fg-k')); };
    brace(x0 - 18, x0 + 3 * dx + 18, '已經過去', '不用：重複、遲到或重播');
    brace(x0 + 4 * dx - 18, x0 + 4 * dx + 18, '下一包', '直接交出');
    brace(x0 + 5 * dx - 18, x0 + 8 * dx + 18, '前面有缺', '暫存，等缺的那包');
    brace(x0 + 4 * dx + 286, 610, '等下一包確認', '連號才算重新開始');
    s.append(T(20, 26, '主機記著「下一包應有的序號」＝ 43。只看序號，不看誰先到。', 'f-ink2 fg-t'));
    return s;
  },
  A8() {
    const s = svgOf(640, 196, '時間軸：44 在 60 ms 先到並暫存。平常等 40 ms，100 ms 那次檢查判 43 遺失；混音還有餘裕時最多等到 660 ms。');
    s.append(hatchDef('a8h'));
    const x = (ms) => 40 + (ms - 40) * 0.82;
    const y = 96;
    s.append(el('line', { x1: x(40), y1: y, x2: 620, y2: y, className: 's-line', 'stroke-width': 1 }));
    for (const ms of [60, 100, 200, 300, 400, 500, 600, 660]) {
      if (x(ms) > 620) continue;
      s.append(el('line', { x1: x(ms), y1: y, x2: x(ms), y2: y + 5, className: 's-strong', 'stroke-width': 1 }));
    }
    s.append(T(x(60), y + 20, '60 ms', 'f-ink3 fg-k', { 'text-anchor': 'middle' }));
    // 暫存的 44 與空著的 43
    s.append(el('rect', { x: x(60) - 2, y: y - 46, width: 36, height: 22, rx: 3, className: 's-voice', fill: 'url(#a8h)', 'stroke-width': 1.2, 'stroke-dasharray': '3 3' }), T(x(60) + 16, y - 30, '43', 'f-ink2 fg-t', { 'text-anchor': 'middle' }));
    s.append(pkt(x(60) + 38, y - 46, 36, '44'));
    s.append(T(x(60) - 2, y - 56, '44 先到，暫存；43 的位置空著', 'f-ink2 fg-t'));
    // 兩個期限
    s.append(el('line', { x1: x(100), y1: y - 14, x2: x(100), y2: y + 50, className: 's-ink', 'stroke-width': 1.6 }));
    s.append(T(x(100) + 6, y + 44, '100 ms 檢查時已等滿 40 ms → 判 43 遺失', 'f-ink fg-t'));
    s.append(el('line', { x1: x(660), y1: y - 14, x2: x(660), y2: y + 80, className: 's-ink3', 'stroke-width': 1.4, 'stroke-dasharray': '4 4' }));
    s.append(T(x(660) - 6, y + 74, '混音餘裕超過 60 ms：最多等 600 ms', 'f-ink2 fg-t', { 'text-anchor': 'end' }));
    s.append(T(20, 22, '期限從最早暫存那包的到達算起。', 'f-ink3 fg-k'));
    return s;
  },
  A9() {
    const s = svgOf(640, 160, '樣本位置：42 結束在 1920。43 的開頭在 1800，和 42 重疊 120 個樣本，整包不用。');
    s.append(hatchDef('a9h'));
    const x = (n) => 40 + (n - 900) * 0.24;
    const y = 60;
    s.append(el('line', { x1: x(900), y1: y + 60, x2: x(3100), y2: y + 60, className: 's-line', 'stroke-width': 1 }));
    for (const n of [960, 1800, 1920, 2880]) s.append(el('line', { x1: x(n), y1: y + 56, x2: x(n), y2: y + 64, className: 's-strong' }), T(x(n), y + 80, String(n), 'f-ink3 fg-k', { 'text-anchor': 'middle' }));
    s.append(el('rect', { x: x(960), y, width: x(1920) - x(960), height: 22, rx: 3, className: 'f-voice' }), T(x(960) + 8, y + 15, '42 已交出', 'fg-pk'));
    s.append(el('rect', { x: x(1800), y: y + 28, width: x(2760) - x(1800), height: 22, rx: 3, className: 'f-layer3' }), T(x(1800) + 60, y + 43, '43 開頭在 1800', 'f-ink2 fg-t'));
    s.append(el('rect', { x: x(1800), y: y + 28, width: x(1920) - x(1800), height: 22, fill: 'url(#a9h)' }));
    s.append(cross(x(2760) + 16, y + 39), T(x(2760) + 30, y + 43, '整包不用，序號照走', 'f-ink fg-t'));
    s.append(T(20, 26, '序號正確，但開頭早於上一包的結尾 → 判無效。', 'f-ink2 fg-t'));
    return s;
  },
  A10() {
    const s = svgOf(640, 120, '房間時鐘：時間軸已寫到的位置（或這包起點，取較遠者）超前現在超過 60 秒，就不寫；剛好 60 秒仍放行。');
    const y = 64;
    s.append(el('line', { x1: 30, y1: y, x2: 610, y2: y, className: 's-line' }));
    s.append(el('line', { x1: 120, y1: y - 18, x2: 120, y2: y + 18, className: 's-ink', 'stroke-width': 1.6 }), T(120, y + 36, '房間現在', 'f-ink fg-t', { 'text-anchor': 'middle' }));
    s.append(el('line', { x1: 480, y1: y - 18, x2: 480, y2: y + 18, className: 's-ink3', 'stroke-dasharray': '4 4' }), T(480, y + 36, '＋60 秒', 'f-ink3 fg-k', { 'text-anchor': 'middle' }));
    s.append(pkt(60, y - 34, 50, '照常'), pkt(520, y - 34, 50, '太遠', 'ghost'), cross(590, y - 23));
    s.append(T(30, 22, '只防記憶體被塞爆；正常收音碰不到這條線。', 'f-ink3 fg-k'));
    return s;
  },
  A11() {
    const s = svgOf(640, 200, '新收音開始時下一次錨：第一包落在房間現在減去它的長度。之後每包照自己的位置放，少一包就留下剛好一包長的洞。');
    s.append(hatchDef('a11h'));
    s.append(el('defs', {}, [arrowDef('a11a')]));
    const yA = 52, yB = 140, x0 = 80, w = 62;
    s.append(T(20, yA + 4, '手機', 'f-ink3 fg-k'), T(20, yB + 4, '時間軸', 'f-ink3 fg-k'));
    s.append(el('line', { x1: x0, y1: yA + 11, x2: 610, y2: yA + 11, className: 's-line' }), el('line', { x1: x0, y1: yB + 11, x2: 610, y2: yB + 11, className: 's-line' }));
    const seqs = ['0', '1', '2', '3', '4', '5', '6'];
    seqs.forEach((n, i) => {
      const x = x0 + 10 + i * (w + 4);
      if (n === '3') s.append(el('rect', { x, y: yA, width: w, height: 22, rx: 3, className: 's-voice', fill: 'none', 'stroke-dasharray': '3 3' }), T(x + w / 2, yA + 15, '沒到', 'f-ink3 fg-k', { 'text-anchor': 'middle' }));
      else s.append(pkt(x, yA, w, `位置 ${i * 960}`));
      const xb = x + 40;
      if (n === '3') s.append(el('rect', { x: xb, y: yB, width: w, height: 22, fill: 'url(#a11h)' }), T(xb + w / 2, yB + 38, '剛好一包長的洞', 'f-ink2 fg-k', { 'text-anchor': 'middle' }));
      else s.append(pkt(xb, yB, w, ''));
      if (n !== '3') s.append(el('path', { d: `M${x + w / 2} ${yA + 24}L${xb + w / 2} ${yB - 2}`, className: 's-ink4', 'stroke-width': 1, 'marker-end': 'url(#a11a)' }));
    });
    s.append(T(x0 + 50, yB - 14, '錨點：房間現在 − 第一包長度', 'f-ink fg-t'));
    s.append(T(20, 22, '同一段收音只下一次錨，之後照位置放。', 'f-ink2 fg-t'));
    return s;
  },
  A12() {
    const s = svgOf(640, 220, '時間軸已寫到結尾。新的一段：剛好接上就寫；比結尾晚就中間記缺口；部分重疊只寫新的尾端；全部重疊就丟掉。');
    s.append(hatchDef('a12h'));
    const xe = 260;
    const row = (y, label, bar, note) => {
      s.append(el('rect', { x: 60, y, width: xe - 60, height: 20, rx: 3, className: 'f-voice-dim' }));
      s.append(el('line', { x1: xe, y1: y - 6, x2: xe, y2: y + 26, className: 's-ink3', 'stroke-dasharray': '3 3' }));
      bar(y);
      s.append(T(20, y + 15, label, 'f-ink3 fg-k'), T(470, y + 15, note, 'f-ink2 fg-t'));
    };
    row(30, '接上', (y) => s.append(pkt(xe, y - 1, 90, '寫入')), '寫入');
    row(76, '較晚', (y) => s.append(el('rect', { x: xe, y, width: 40, height: 20, fill: 'url(#a12h)' }), pkt(xe + 40, y - 1, 90, '寫入')), '中間記缺口，照位置寫');
    row(122, '部分', (y) => s.append(el('rect', { x: xe - 40, y: y - 1, width: 40, height: 22, rx: 3, className: 'f-layer3' }), pkt(xe, y - 1, 50, '尾端')), '只寫新的尾端');
    row(168, '全部', (y) => s.append(el('rect', { x: xe - 110, y: y - 1, width: 90, height: 22, rx: 3, className: 'f-layer3' }), cross(xe - 5, y + 10)), '丟掉');
    s.append(T(xe - 4, 16, '已寫的結尾', 'f-ink3 fg-k', { 'text-anchor': 'middle' }));
    return s;
  },
  A13() {
    const s = svgOf(640, 230, '洞前的聲音學一個週期，重複進洞：前 10 ms 全量，之後淡出，最多 60 ms。混音必須還沒播到洞口前 8 ms。紀錄上那段仍是缺口。');
    s.append(hatchDef('a13h'));
    const ms = (t) => 140 + t * 4.2;          // 洞口 = 0 ms
    const y = 92, amp = 26;
    // 洞前真的聲音
    let d = `M${ms(-28)} ${y}`;
    for (let t = -28; t <= 0; t += 0.5) d += `L${ms(t)} ${y - amp * Math.sin(t * 0.9) * (0.75 + 0.25 * Math.sin(t * 0.21))}`;
    s.append(el('path', { d, className: 's-voice', 'stroke-width': 1.6, fill: 'none' }));
    // 補出來的：同一個週期，10 ms 後淡出（60 ms 內）
    let f = `M${ms(0)} ${y}`;
    const fill = 20;                           // 這個洞 20 ms
    for (let t = 0; t <= fill; t += 0.5) {
      const env = t <= 10 ? 1 : Math.max(0, 1 - (t - 10) / 50);
      f += `L${ms(t)} ${y - amp * env * Math.sin(t * 0.9) * (0.75 + 0.25 * Math.sin(-t * 0.21))}`;
    }
    s.append(el('path', { d: f, className: 's-voice', 'stroke-width': 1.6, fill: 'none', 'stroke-dasharray': '4 3' }));
    // 包絡：10 ms 全量、之後到 60 ms 淡到 0
    s.append(el('path', { d: `M${ms(0)} ${y - amp - 10}H${ms(10)}L${ms(60)} ${y - 4}`, className: 's-ink3', 'stroke-width': 1, fill: 'none', 'stroke-dasharray': '2 3' }));
    s.append(T(ms(10) + 4, y - amp - 14, '10 ms 全量，之後淡出；最多到 60 ms', 'f-ink3 fg-k'));
    // 洞後那包
    s.append(pkt(ms(fill), y - 11, 110, '44 接上'));
    s.append(T(ms(fill) + 118, y + 4, '補到一半淡掉的，從靜音淡入', 'f-ink3 fg-k'));
    // 洞口與 8 ms 防線
    s.append(el('line', { x1: ms(0), y1: y - 48, x2: ms(0), y2: y + 60, className: 's-ink', 'stroke-width': 1.4 }), T(ms(0), y + 76, '洞口', 'f-ink fg-t', { 'text-anchor': 'middle' }));
    s.append(el('line', { x1: ms(-8), y1: y - 30, x2: ms(-8), y2: y + 60, className: 's-ink3', 'stroke-dasharray': '3 3' }), T(ms(-8) - 4, y + 76, '−8 ms', 'f-ink3 fg-k', { 'text-anchor': 'end' }));
    s.append(T(20, 22, '混音讀到這條虛線之前才補得到：補音要改寫洞前最後幾 ms，已播出去的改不了。', 'f-ink2 fg-t'));
    // 紀錄列
    const yr = 188;
    s.append(T(20, yr + 15, '紀錄', 'f-ink3 fg-k'));
    s.append(el('rect', { x: ms(-28), y: yr, width: ms(0) - ms(-28), height: 20, rx: 3, className: 'f-voice-dim' }));
    s.append(el('rect', { x: ms(0), y: yr, width: ms(fill) - ms(0), height: 20, fill: 'url(#a13h)' }));
    s.append(el('rect', { x: ms(fill), y: yr, width: 110, height: 20, rx: 3, className: 'f-voice-dim' }));
    s.append(T(ms(fill) + 118, yr + 15, '仍記 960 個樣本缺失（測量、錄音品質看得到）', 'f-ink2 fg-t'));
    return s;
  },
  // A14 先講「為什麼讀在混音位置＋提前量就對得回去」，再講讀過頭怎麼辦
  A14() {
    const box = document.createElement('div');
    box.className = 'fg-stack';
    box.append(alignFig(), overrunFig());
    return box;
  },
};
// 例子和「一次錄音」同一個：最後採用的 190 ms（測量值＝提前量）
function alignFig() {
  const s = svgOf(640, 250, '同一句歌：伴奏在時間軸 60 ms 處，人聲晚 190 ms，在 250 ms 處。混音在 60 ms 讀伴奏，人聲讀 60＋190＝250 ms，兩邊是同一句。混音比現在晚 600 ms，最多往前讀到現在前 200 ms。');
  s.append(el('defs', {}, [arrowDef('a14b')]));
  const x = (ms) => 76 + ms * 0.8;
  const yB = 62, yV = 132, hh = 22, line = 80;
  const now = 660, mix = 60, lag = 190;
  s.append(T(20, 22, '例：測量採用的結果是，同一句人聲比伴奏晚 190 ms。', 'f-ink2 fg-t'));
  s.append(T(20, yB + 15, '伴奏', 'f-ink3 fg-k'), T(20, yV + 15, '人聲', 'f-ink3 fg-k'));
  // 已到的聲音（到「現在」為止）
  s.append(el('rect', { x: x(-20), y: yB, width: x(now) - x(-20), height: hh, rx: 3, className: 'f-backing-dim' }));
  s.append(el('rect', { x: x(-20), y: yV, width: x(now) - x(-20), height: hh, rx: 3, className: 'f-voice-dim' }));
  // 同一句
  s.append(el('rect', { x: x(mix), y: yB, width: line, height: hh, rx: 3, className: 'f-backing' }), T(x(mix) + line / 2, yB + 15, '同一句', 'fg-pk', { 'text-anchor': 'middle' }));
  s.append(el('rect', { x: x(mix + lag), y: yV, width: line, height: hh, rx: 3, className: 'f-voice' }), T(x(mix + lag) + line / 2, yV + 15, '同一句', 'fg-pk', { 'text-anchor': 'middle' }));
  // 混音位置
  s.append(el('line', { x1: x(mix), y1: yB - 14, x2: x(mix), y2: yV + 40, className: 's-ink', 'stroke-width': 1.6 }));
  s.append(T(x(mix), yV + 58, '混音位置', 'f-ink fg-t', { 'text-anchor': 'middle' }), T(x(mix), yV + 76, '＝現在 − 600 ms', 'f-ink3 fg-k', { 'text-anchor': 'middle' }));
  // 提前量
  s.append(el('path', { d: `M${x(mix)} ${yV - 14}H${x(mix + lag) - 3}`, className: 's-voice', 'stroke-width': 1.6, 'marker-end': 'url(#a14b)' }));
  s.append(T(x(mix) + 8, yV - 20, '＋提前量 190 ms（測量值）', 'f-ink fg-t'));
  s.append(T(x(mix + lag) + line + 8, yV + 15, '← 人聲讀這裡', 'f-ink2 fg-t'));
  // 現在與上限
  s.append(el('line', { x1: x(now), y1: yB - 14, x2: x(now), y2: yV + 40, className: 's-ink2', 'stroke-width': 1.2 }), T(x(now), yV + 58, '現在', 'f-ink2 fg-t', { 'text-anchor': 'middle' }));
  s.append(el('line', { x1: x(now - 200), y1: yV + hh + 2, x2: x(now - 200), y2: yV + 40, className: 's-ink3', 'stroke-dasharray': '3 3' }));
  s.append(T(x(now - 200), yV + 58, '最多讀到這裡', 'f-ink3 fg-k', { 'text-anchor': 'middle' }), T(x(now - 200), yV + 76, '（提前 400 ms）', 'f-ink3 fg-k', { 'text-anchor': 'middle' }));
  s.append(T(20, 240, '混音預設晚 600 ms 讀，人聲才有空間往前讀；人聲晚超過 400 ms 時，多的部分對不回來（仍聽得到，只是晚）。', 'f-ink2 fg-t'));
  return s;
}
// A14 第二張：讀過頭時先觀察、再往回拉
function overrunFig() {
    const s = svgOf(640, 236, '讀取位置＝混音位置＋提前量。已到的聲音有個盡頭。讀取位置超過盡頭時，先觀察 200 ms，仍超出就往回拉到盡頭之前再留 200 ms。');
    s.append(el('defs', {}, [arrowDef('a14a')]));
    s.append(hatchDef('a14h'));
    const y = 96;
    const xMix = 90, xEnd = 420;
    s.append(el('line', { x1: 30, y1: y, x2: 620, y2: y, className: 's-line' }));
    s.append(T(620, y + 20, '人聲時間軸 →', 'f-ink3 fg-k', { 'text-anchor': 'end' }));
    // 已到的聲音
    s.append(el('rect', { x: 40, y: y - 12, width: xEnd - 40, height: 24, rx: 3, className: 'f-voice-dim' }));
    s.append(el('rect', { x: xEnd, y: y - 12, width: 150, height: 24, fill: 'url(#a14h)' }));
    s.append(el('line', { x1: xEnd, y1: y - 30, x2: xEnd, y2: y + 30, className: 's-voice', 'stroke-width': 2 }), T(xEnd + 6, y - 34, '已到聲音的盡頭', 'f-ink fg-t'));
    // 混音位置與提前量
    s.append(el('line', { x1: xMix, y1: y - 20, x2: xMix, y2: y + 20, className: 's-ink', 'stroke-width': 1.6 }), T(xMix, y + 40, '混音位置', 'f-ink fg-t', { 'text-anchor': 'middle' }));
    const xRead = 500;
    s.append(el('path', { d: `M${xMix} ${y - 40}H${xRead - 4}`, className: 's-ink2', 'stroke-width': 1.2, 'marker-end': 'url(#a14a)' }), T(xMix + 8, y - 46, '＋提前量（測量出的人聲延遲）', 'f-ink2 fg-t'));
    s.append(el('line', { x1: xRead, y1: y - 46, x2: xRead, y2: y + 20, className: 's-ink3', 'stroke-dasharray': '3 3' }), T(xRead, y + 40, '要讀的位置', 'f-ink2 fg-t', { 'text-anchor': 'middle' }));
    s.append(T(xRead + 6, y - 16, '超出', 'f-ink3 fg-k'));
    // 往回拉
    const xBack = xEnd - 90;
    s.append(el('path', { d: `M${xRead} ${y + 58}H${xBack + 4}`, className: 's-voice', 'stroke-width': 1.6, 'marker-end': 'url(#a14a)' }));
    s.append(el('line', { x1: xBack, y1: y + 46, x2: xBack, y2: y + 70, className: 's-voice', 'stroke-width': 1.6 }));
    s.append(T(xBack, y + 90, '拉回後：盡頭之前再留 200 ms', 'f-ink fg-t'), T(xBack, y + 108, '先觀察 200 ms 才拉；', 'f-ink3 fg-k'), T(xBack, y + 124, '慢慢耗盡時先退到讀得到，餘裕每格補 0.2 ms', 'f-ink3 fg-k'));
    s.append(T(20, 22, '每 20 ms 一格，讀之前先比：要讀的位置到了沒？', 'f-ink2 fg-t'));
    return s;
}
// 其餘各顆
Object.assign(F, {
  A15() {
    const s = svgOf(640, 190, '輸出的音量包絡：沒有樣本時 2 ms 淡到 0；恢復時 2 ms 淡回；換收音時舊的收斂、新的從 0 淡入。');
    s.append(hatchDef('a15h'));
    const y = 120, top = 50;
    s.append(el('line', { x1: 30, y1: y, x2: 620, y2: y, className: 's-line' }));
    // 沒有樣本的區段
    s.append(el('rect', { x: 196, y: y - 4, width: 150, height: 8, fill: 'url(#a15h)' }));
    s.append(el('path', { d: `M40 ${top}H180L196 ${y}H346L362 ${top}H470L486 ${y - 40}L502 ${y}L518 ${top + 10}H610`, className: 's-voice', 'stroke-width': 2, fill: 'none', 'stroke-linejoin': 'round' }));
    const mark = (x, t, sub) => { s.append(el('line', { x1: x, y1: y + 6, x2: x, y2: y + 16, className: 's-ink3' }), T(x, y + 34, t, 'f-ink fg-t', { 'text-anchor': 'middle' }), T(x, y + 52, sub, 'f-ink3 fg-k', { 'text-anchor': 'middle' })); };
    mark(188, '沒有樣本', '2 ms 淡到 0');
    mark(354, '恢復有聲', '2 ms 淡回');
    mark(494, '換了收音', '先收斂，再從 0 淡入');
    s.append(T(20, 22, '只看邊緣：直接切會喀一聲，所以每個邊緣都用 2 ms 接平。', 'f-ink2 fg-t'));
    return s;
  },
  D3() {
    const s = svgOf(640, 190, '提示音：主機請手機在 200 ms 後放三個音（0、125、330 ms）。它們經過喇叭、麥克風、網路回到主機，晚了一段時間；主機等到這段聲音收齊才分析。');
    s.append(el('defs', {}, [arrowDef('d3a')]));
    const x = (ms) => 60 + ms * 0.62;
    const tone = (ms, y, cls, w = 40) => el('rect', { x: x(ms), y, width: w * 0.62, height: 18, rx: 3, className: cls });
    s.append(T(20, 22, '手機在 200 ms 後放三個音；主機聽到的是晚了一段的同一串。', 'f-ink2 fg-t'));
    s.append(T(20, 66, '放出', 'f-ink3 fg-k'), T(20, 136, '主機收到', 'f-ink3 fg-k'));
    s.append(el('line', { x1: x(0), y1: 70, x2: 620, y2: 70, className: 's-line' }), el('line', { x1: x(0), y1: 140, x2: 620, y2: 140, className: 's-line' }));
    for (const t of [0, 125, 330]) s.append(tone(t, 52, 'f-voice'), tone(t + 230, 122, 'f-voice-dim'));
    s.append(el('path', { d: `M${x(0) + 12} 74L${x(230) + 12} 118`, className: 's-ink3', 'stroke-width': 1, 'stroke-dasharray': '3 3', 'marker-end': 'url(#d3a)' }));
    s.append(T(x(40), 104, '晚了多少？', 'f-ink fg-t'));
    s.append(el('line', { x1: x(600), y1: 112, x2: x(600), y2: 160, className: 's-ink', 'stroke-width': 1.4 }), T(x(600) - 4, 176, '收齊 → 分析', 'f-ink fg-t', { 'text-anchor': 'end' }));
    s.append(T(x(0), 90, '0', 'f-ink3 fg-k'), T(x(125), 90, '125', 'f-ink3 fg-k'), T(x(330), 90, '330 ms', 'f-ink3 fg-k'));
    s.append(T(620, 176, '8 秒還沒收齊 → 逾時', 'f-ink3 fg-k', { 'text-anchor': 'end' }));
    return s;
  },
  D5() {
    const s = svgOf(640, 180, '兩側相減：手機那側（喇叭→麥克風→主機）減去 Robot 那側（Robot→主機），再加上 Robot 播放器比歌曲時間快慢多少，就是人聲要提前的量。');
    const y1 = 56, y2 = 104, x0 = 40, k = 0.9;
    const bar = (y, w, cls, label) => s.append(el('rect', { x: x0 + 90, y, width: w * k, height: 22, rx: 3, className: cls }), T(x0 + 98, y + 15, label, cls === 'f-voice' ? 'fg-pk' : 'f-ink fg-t'));
    s.append(T(20, 22, '測量值 ＝ 手機延遲 − Robot 延遲 ＋ 播放器偏差', 'f-ink fg-t'));
    s.append(T(x0, y1 + 15, '手機那側', 'f-ink3 fg-k'), T(x0, y2 + 15, 'Robot 那側', 'f-ink3 fg-k'));
    bar(y1, 420, 'f-voice', '喇叭 → 麥克風 → 主機');
    bar(y2, 150, 'f-backing', 'Robot → 主機');
    s.append(el('rect', { x: x0 + 90 + 150 * k, y: y2, width: 270 * k, height: 22, rx: 3, className: 's-ink3', fill: 'none', 'stroke-dasharray': '3 3' }));
    s.append(T(x0 + 90 + 150 * k + 10, y2 + 15, '差 ＝ 人聲比伴奏多晚', 'f-ink2 fg-t'));
    s.append(T(20, 160, '信心取兩側較弱的那個；房間沒在播歌時，套用時不加播放器偏差。', 'f-ink3 fg-k'));
    return s;
  },
  D8() {
    const s = svgOf(640, 170, '三窗的結果落在 25 ms 內才確認。還沒確認前，信心夠的那窗可以先暫用。');
    const x = (ms) => 80 + (ms - 220) * 5;
    const y = 92;
    s.append(T(20, 22, '每窗一個結果；最近三窗彼此差 ≤25 ms → 確認。', 'f-ink2 fg-t'));
    s.append(el('line', { x1: 40, y1: y, x2: 620, y2: y, className: 's-line' }));
    for (const ms of [240, 260, 280, 300]) s.append(el('line', { x1: x(ms), y1: y, x2: x(ms), y2: y + 5, className: 's-strong' }), T(x(ms), y + 22, `${ms} ms`, 'f-ink3 fg-k', { 'text-anchor': 'middle' }));
    s.append(el('rect', { x: x(258), y: y - 34, width: x(283) - x(258), height: 39, rx: 4, className: 'f-voice-dim' }));
    [[262, '第 1 窗'], [271, '第 2 窗'], [279, '第 3 窗']].forEach(([ms, t], i) => s.append(el('circle', { cx: x(ms), cy: y - 12, r: 5, className: 'f-voice' }), T(x(ms), y - 22 - (i % 2) * 12, t, 'f-ink2 fg-k', { 'text-anchor': 'middle' })));
    s.append(T(x(258), y + 46, '25 ms 以內 → 確認', 'f-ink fg-t'));
    s.append(T(20, 160, '第 1 窗信心 ≥0.55、又還沒有確認值 → 先暫用，混音不必空等。', 'f-ink3 fg-k'));
    return s;
  },
  D9() {
    const s = svgOf(640, 200, '持續驗證：每 30 秒一窗。差 30 ms 內算穩定；第一次超過先存疑，馬上再收一窗；同方向而且兩窗差 25 ms 內才確認漂移。');
    const y0 = 110, x = (t) => 40 + t * 9, v = (ms) => y0 - ms * 1.1;
    s.append(T(20, 22, '和確認值比；連兩窗同方向才算真的變了。', 'f-ink2 fg-t'));
    s.append(el('rect', { x: x(0), y: v(30), width: x(62) - x(0), height: v(-30) - v(30), className: 'f-layer2' }));
    s.append(el('line', { x1: x(0), y1: y0, x2: x(62), y2: y0, className: 's-ink3', 'stroke-dasharray': '4 4' }));
    s.append(T(x(62) + 6, y0 + 4, '確認值', 'f-ink3 fg-k'), T(x(62) + 6, v(30) + 4, '+30 ms', 'f-ink3 fg-k'));
    const pt = (t, ms, cls = 'f-voice') => s.append(el('circle', { cx: x(t), cy: v(ms), r: 5, className: cls }));
    pt(0, 8); pt(30, -10);
    s.append(T(x(15), y0 + 50, '穩定', 'f-ink2 fg-t', { 'text-anchor': 'middle' }));
    pt(48, 44); pt(55, 50);
    s.append(T(x(48), v(44) - 12, '存疑', 'f-ink2 fg-k', { 'text-anchor': 'middle' }), T(x(55), v(50) - 12, '馬上再一窗', 'f-ink2 fg-k'));
    s.append(T(x(52), y0 + 50, '同方向、差 ≤25 ms → 確認漂移', 'f-ink fg-t', { 'text-anchor': 'middle' }));
    s.append(T(20, 190, '兩窗不一致 → 維持原值，30 秒後從頭再驗。', 'f-ink3 fg-k'));
    return s;
  },
  D12() {
    const s = svgOf(640, 190, '估計值怎麼放：第一個候選直接放；離目前 20 ms 內慢慢走；接近目前目標就維持；差很遠要連續 1 秒落在同一處才放。');
    const y = 96, x = (ms) => 60 + ms * 2.4;
    s.append(T(20, 22, '目前目標在 100 ms；新的候選落在哪裡，決定怎麼動。', 'f-ink2 fg-t'));
    s.append(el('line', { x1: 40, y1: y, x2: 620, y2: y, className: 's-line' }));
    s.append(el('rect', { x: x(80), y: y - 10, width: x(120) - x(80), height: 20, className: 'f-voice-dim' }));
    s.append(el('line', { x1: x(100), y1: y - 22, x2: x(100), y2: y + 22, className: 's-voice', 'stroke-width': 2 }), T(x(100), y - 28, '目前目標', 'f-ink fg-t', { 'text-anchor': 'middle' }));
    s.append(T(x(100), y + 40, '±20 ms：慢慢走', 'f-ink2 fg-t', { 'text-anchor': 'middle' }));
    s.append(el('line', { x1: x(200), y1: y - 14, x2: x(200), y2: y + 14, className: 's-ink3', 'stroke-dasharray': '3 3' }), T(x(200), y + 40, '差很遠：同一處連續 1 秒才放', 'f-ink2 fg-t', { 'text-anchor': 'middle' }));
    s.append(T(20, 168, '這首歌第一個候選直接放；沒有候選就停在目前聽到的位置。', 'f-ink3 fg-k'));
    return s;
  },
  // 事件圖共用：一列一件事，豎線是事件發生的那一刻
  E1() {
    const s = svgOf(640, 190, '接手時的比對。小柏確認時看到小安拿著：主機收到時還是小安，換成小柏；已經空了，小柏拿到；變成小美，不給，小美照唱。');
    s.append(el('defs', {}, [arrowDef('e1a')]));
    const X = [20, 230, 440];
    ['小柏確認接手時，看到', '主機收到時，拿著的是', '結果'].forEach((t, i) => s.append(T(X[i], 24, t, 'f-ink3 fg-k')));
    [['小安', '小安', '換成小柏'], ['小安', '沒有人', '小柏拿到'], ['小安', '小美', '不給，小美照唱']].forEach((r, i) => {
      const y = 62 + i * 46, no = i === 2;
      s.append(el('line', { x1: 20, y1: y + 18, x2: 620, y2: y + 18, className: 's-line' }));
      s.append(T(X[0], y, r[0], 'f-ink fg-t'), T(X[1], y, r[1], 'f-ink fg-t'), T(X[2], y, r[2], no ? 'f-ink2 fg-t' : 'f-ink fg-t'));
      s.append(el('path', { d: `M${X[0] + 40} ${y - 4}H${X[1] - 14}`, className: 's-ink3', 'stroke-width': 1.2, 'stroke-dasharray': '2 4' }));
      if (no) s.append(el('path', { d: `M${X[1] + 40} ${y - 4}H${X[2] - 40}`, className: 's-ink3', 'stroke-width': 1.2 }), cross(X[2] - 24, y - 4));
      else s.append(el('path', { d: `M${X[1] + (i ? 52 : 40)} ${y - 4}H${X[2] - 14}`, className: 's-ink2', 'stroke-width': 1.4, 'marker-end': 'url(#e1a)' }));
    });
    return s;
  },
  E2() {
    const s = svgOf(640, 232, '小安換成小柏的那一刻：人聲立刻換；晚多少作廢重量；歌先由小安的手機放，小柏的手機準備好才接過去；錄音沒有停。');
    const x0 = 96, cut = 270, ready = 440, x1 = 620;
    const lane = (y, t) => s.append(T(20, y + 15, t, 'f-ink2 fg-t'));
    const bar = (a, b, y, cls, t, on = true) => s.append(el('rect', { x: a, y, width: b - a, height: 22, rx: 3, className: cls }), T(a + 8, y + 15, t, on ? 'fg-pk' : 'f-ink2 fg-t'));
    lane(40, '人聲'); bar(x0, cut - 2, 40, 'f-voice', '小安'); bar(cut + 2, x1, 40, 'f-voice-b', '小柏');
    lane(80, '晚多少'); bar(x0, cut - 2, 80, 'f-layer3', '190 ms', false); s.append(T(cut + 10, 95, '作廢，從頭量', 'f-ink2 fg-t'));
    lane(120, '歌'); bar(x0, ready - 2, 120, 'f-backing', '小安的手機放'); bar(ready + 2, x1, 120, 'f-backing', '小柏的手機放');
    lane(160, '錄音'); bar(x0, x1, 160, 'f-output', '沒有停');
    s.append(el('line', { x1: cut, y1: 28, x2: cut, y2: 192, className: 's-ink', 'stroke-width': 1.6 }), T(cut, 20, '換人', 'f-ink fg-t', { 'text-anchor': 'middle' }));
    s.append(el('line', { x1: ready, y1: 112, x2: ready, y2: 204, className: 's-ink3', 'stroke-width': 1.2, 'stroke-dasharray': '3 3' }), T(ready, 220, '小柏的手機準備好', 'f-ink2 fg-t', { 'text-anchor': 'middle' }));
    return s;
  },
  E3() {
    const s = svgOf(640, 170, '放下麥克風之後：收到的人聲播完才退場；伴奏和錄音照樣往下走。');
    const x0 = 96, cut = 290, tail = 356, x1 = 620;
    const lane = (y, t) => s.append(T(20, y + 15, t, 'f-ink2 fg-t'));
    s.append(hatchDef('e3h'));
    lane(40, '人聲');
    s.append(el('rect', { x: x0, y: 40, width: cut - x0, height: 22, rx: 3, className: 'f-voice' }), T(x0 + 8, 55, '小安', 'fg-pk'));
    s.append(el('rect', { x: cut, y: 40, width: tail - cut, height: 22, rx: 3, className: 'f-voice-dim' }), T(tail + 10, 55, '收到的先播完，之後空著', 'f-ink2 fg-t'));
    lane(80, '伴奏'); s.append(el('rect', { x: x0, y: 80, width: x1 - x0, height: 22, rx: 3, className: 'f-backing' }), T(x0 + 8, 95, '照放', 'fg-pk'));
    lane(120, '錄音'); s.append(el('rect', { x: x0, y: 120, width: x1 - x0, height: 22, rx: 3, className: 'f-output' }), T(x0 + 8, 135, '沒有停', 'fg-pk'));
    s.append(el('line', { x1: cut, y1: 28, x2: cut, y2: 152, className: 's-ink', 'stroke-width': 1.6 }), T(cut, 20, '放下', 'f-ink fg-t', { 'text-anchor': 'middle' }));
    return s;
  },
  E4() {
    const s = svgOf(640, 238, '斷線後的 5 秒：手機在 0.1、0.5、1.5 秒等時間點重連。5 秒內接回就留著；滿 5 秒聲音還在送就再等 5 秒；沒有聲音就收回。');
    const x = (t) => 150 + t * 42, y0 = 48;
    s.append(T(20, y0 + 4, '手機自己重連', 'f-ink2 fg-t'));
    s.append(el('line', { x1: x(0), y1: y0, x2: x(10) + 20, y2: y0, className: 's-line' }));
    [0.1, 0.5, 1.5, 2.5, 3.5, 4.5].forEach((t) => s.append(el('circle', { cx: x(t), cy: y0, r: 3.5, className: 'f-ink2' })));
    [[0, '斷線'], [5, '5 秒'], [10, '10 秒']].forEach(([t, l]) => s.append(el('line', { x1: x(t), y1: 30, x2: x(t), y2: 208, className: t ? 's-ink3' : 's-ink', 'stroke-width': t ? 1.2 : 1.6, 'stroke-dasharray': t ? '3 3' : null }), T(x(t), 22, l, 'f-ink fg-t', { 'text-anchor': 'middle' })));
    const row = (y, name, a, b, end, t) => {
      s.append(T(20, y + 15, name, 'f-ink2 fg-t'), el('rect', { x: x(a), y, width: x(b) - x(a), height: 22, rx: 3, className: 'f-voice-dim' }), T(x(a) + 8, y + 15, '留著', 'f-ink2 fg-t'));
      if (end === 'on') s.append(el('rect', { x: x(b) + 2, y, width: x(10) + 20 - x(b), height: 22, rx: 3, className: 'f-voice' }), T(x(b) + 12, y + 15, t, 'fg-pk'));
      else s.append(T(x(b) + 12, y + 15, t, 'f-ink fg-t'));
    };
    row(76, '接回了', 0, 1.5, 'on', '接著唱');
    row(120, '聲音還在送', 0, 10, '', '');
    s.append(T(x(5) + 8, 135, '再等 5 秒', 'f-ink2 fg-t'));
    row(164, '沒有聲音', 0, 5, '', '收回，麥克風空出來');
    s.append(T(20, 230, '圓點是重連時刻，假設每次都立刻失敗。', 'f-ink3 fg-k'));
    return s;
  },
});

export const figure = (id) => (F[id] ? F[id]() : el('svg'));
export const hasFigure = (id) => !!F[id];
