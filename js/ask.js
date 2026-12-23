// 總圖上的四個問題：主線留在原位，一次疊上一個問題。由 js/home.js 開關，桌機共用總圖的座標。
// 「誰能唱、誰能換歌」規則對照 Relay ca790fd：
//   participant-session.ts（拿、接手、放下）、mic-owner-transition.ts（換人後的影響）、
//   room-song-command-session.ts begin()（換歌與暫停的權限）、take-command-handlers.ts 與 take-start-policy.ts（錄音）、
//   public/song-surface.js 與 shared/playback-policy.js canChangeRoomSong()（聽眾沒有播放器；換歌鈕只給拿麥克風的人，麥克風空著時才大家都有）、
//   public/source.js applyTimeline()（Robot 跟著手機回報的進度）、config.ts（斷線預設等 5 秒）。
// 「晚多少是怎麼量的」規則對照：
//   server.ts refreshLiveMicNetworkCompensation()（播放位置估算一直在算，有測量值時只備著）、
//   mic-path-memory.ts（沿用這支麥克風過去五次的中位數）、boot-probe-coordinator.ts（提示音，每側最多三次）、
//   probe-take-stand-in.ts（錄音中由歌曲比對頂替）、content-calibration-coordinator.ts maybeStartAutomatic()（等提示音結束）、
//   calibration-session.ts（三窗差 25 ms 內才確認）。數字沿用機制圖譜的例子：估算 140、提示音 195、比歌曲 190。
// 「出問題時誰會知道」規則對照：product-issues.ts（問題、影響、怎麼恢復）、product-view-model.ts（嚴重＝不能開始錄音）、
//   server.ts broadcastProductStatus()（同一份送給所有人）、public/live-i18n.js 與 i18n.js（畫面上的字）、monitor-*.ts（聽眾各自丟格）。
// 「兩個人一起唱」規則對照：docs/CHOIR.md、choir-seat.ts（加入、退出、主麥克風放下就結束）、choir-lead.ts（連續 4 個回報確認手機目前的提早量後，晚超過 100 ms 才再提早）。
import { withFrom } from './lib/back.js';

const $ = (s) => document.querySelector(s);
const NS = 'http://www.w3.org/2000/svg';
const mk = (n, a, p, t) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); if (t != null) e.textContent = t; p?.append(e); return e; };
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const root = $('#ask'), svg = $('#askSvg'), say = $('#say'), rows = $('#rows'), head = $('#mapTop'), stick = $('#stick');

// 主線的位置和首頁 js/home.js 的 DESK、MOB 相同
const DESK = {
  w: 1200, h: 560,
  voice: [[90, 110], [500, 110], [700, 277], [790, 277]], back: [[90, 470], [500, 470], [700, 283], [790, 283]],
  out: [[[790, 280], [980, 280], [1060, 170], [1150, 170]], [[980, 280], [1060, 390], [1150, 390]]],
  dash: [[[420, 118], [420, 462]], [[428, 280], [660, 280]]], taps: [[420, 110], [420, 470]],
  st: [
    [[90, 110], 'phone', '手機', '歌手跟著唱', 'above', 'start', 'voice'], [[220, 110], 's1', '① 收音', '手機錄下人聲', 'above', 'middle', 'voice'],
    [[330, 110], 's2', '② 傳輸', '經網路送到主機', 'above', 'middle', 'voice'], [[90, 470], 'robot', 'Robot', '播同一首歌', 'below', 'start', 'back'],
    [[300, 470], 'hostb', '主機接收伴奏', '錄下播放器的聲音', 'below', 'middle', 'back'], [[432, 200], 's3', '③ 測量', '取片段比對、估計差距', 'right', 'start', ''],
    [[544, 280], 's4', '④ 採用', '定出目標提前量', 'above', 'middle', ''], [[790, 280], 's5', '⑤ 對齊', '把人聲往前讀', 'above', 'middle', 'ink'],
    [[900, 280], 's6', '⑥ 混音', '兩路合成一路', 'below', 'middle', 'out'], [[1150, 170], 'aud', '聽眾', '聽到混音', 'above', 'end', 'out'],
    [[1150, 390], 's7', '⑦ 錄音', '存成檔案', 'below', 'end', 'out'],
  ],
  zones: [[[36, 60], [275, 60], [275, 262], [36, 262]], [[36, 395], [232, 395], [232, 540], [36, 540]], [[1085, 104], [1196, 104], [1196, 326], [1085, 326]],
    [[388, 60], [1064, 60], [1064, 340], [1196, 340], [1196, 540], [248, 540], [248, 274], [388, 274]]],
  host: [402, 82],
  song: [300, 300], room: { gate: [640, 110], songPos: 'right', p: {
    left: [[82, 110], [56, 110], [56, 36], [640, 36], [640, 99]], right: [[1158, 170], [1180, 170], [1180, 36], [640, 36], [640, 99]],
    report: [[90, 118], [90, 300], [292, 300]], follow: [[300, 308], [300, 362], [90, 362], [90, 461]], rec: [[651, 110], [1040, 110], [1040, 390], [1141, 390]],
  }, verbs: { left: [106, 122], right: [1158, 184, 1] }, say: [656, 124, 1020] },
  time: { gate: [544, 280], meet: [420, 280], songPos: 'above', p: {
    ask: [[411, 280], [388, 280], [388, 36], [56, 36], [56, 110], [82, 110]],
    mic: [[98, 110], [420, 110], [420, 270]], deaf: [[98, 110], [150, 110]], robot: [[98, 470], [420, 470], [420, 290]],
    pos: [[90, 118], [90, 300], [292, 300]], rpos: [[90, 462], [90, 362], [300, 362], [300, 308]], est: [[308, 300], [500, 300], [500, 280], [533, 280]],
    got: [[430, 280], [533, 280]], use: [[555, 280], [700, 280], [781, 280]],
  }, verbs: { cond: [106, 122], taking: [1158, 448, 1], how: [656, 62] }, say: [656, 62, 1040, 34] },
  state: { gate: [640, 110], p: {
    left: [[82, 110], [56, 110], [56, 36], [640, 36], [640, 99]], right: [[1158, 170], [1180, 170], [1180, 36], [640, 36], [640, 99]],
    robot: [[98, 470], [500, 470], [640, 339], [640, 121]], late: [[909, 280], [980, 280], [1046, 189]],
  }, verbs: { sPhone: [106, 122], sRobot: [106, 380], sAud: [1158, 184, 1] }, say: [656, 124, 1052],
  zones: [[[36, 60], [275, 60], [275, 262], [36, 262]], [[36, 368], [232, 368], [232, 540], [36, 540]], [[1085, 104], [1196, 104], [1196, 326], [1085, 326]],
    [[388, 60], [1064, 60], [1064, 340], [1196, 340], [1196, 540], [248, 540], [248, 274], [388, 274]]] },
  duo: { gate: [900, 400], b: [600, 490], bPos: 'above', p: {
    b: [[608, 490], [900, 490], [900, 411]], up: [[900, 389], [900, 289]],
    hearL: [[909, 280], [980, 280], [1060, 170], [1141, 170]], hearR: [[909, 280], [980, 280], [1060, 390], [1141, 390]],
  }, verbs: { duoA: [106, 122], duoB: [606, 502] }, say: [656, 62, 1020],
  zones: [[[36, 60], [275, 60], [275, 262], [36, 262]], [[36, 395], [232, 395], [232, 540], [36, 540]], [[1085, 104], [1196, 104], [1196, 326], [1085, 326]], [[570, 424], [880, 424], [880, 540], [570, 540]],
    [[388, 60], [1064, 60], [1064, 340], [1196, 340], [1196, 540], [892, 540], [892, 412], [558, 412], [558, 540], [248, 540], [248, 274], [388, 274]]] },
};
const MOB = {
  w: 400, h: 660,
  voice: [[70, 40], [70, 320], [197, 394]], back: [[330, 40], [330, 320], [203, 394]],
  out: [[[200, 398], [200, 510], [95, 580], [95, 612]], [[200, 510], [305, 580], [305, 612]]],
  dash: [[[78, 230], [322, 230]], [[200, 296], [200, 362]]], taps: [[70, 230], [330, 230]],
  st: [
    [[70, 40], 'phone', '手機', '歌手跟著唱', 'right', '', 'voice'], [[70, 95], 's1', '① 收音', '手機錄下人聲', 'right', '', 'voice'], [[70, 150], 's2', '② 傳輸', '經網路送到主機', 'right', '', 'voice'],
    [[330, 40], 'robot', 'Robot', '另一台播放器', 'left', '', 'back'], [[330, 95], 'hostb', '主機接收伴奏', '錄下播放器的聲音', 'left', '', 'back'],
    [[200, 230], 's3', '③ 測量', '取片段比對、估計差距', 'below', 'middle', ''], [[200, 312], 's4', '④ 採用', '目標提前量', 'right', '', ''],
    [[200, 400], 's5', '⑤ 對齊', '把人聲往前讀', 'right', '', 'ink'], [[200, 470], 's6', '⑥ 混音', '兩路合成一路', 'right', '', 'out'],
    [[95, 612], 'aud', '聽眾', '聽到混音', 'below', 'middle', 'out'], [[305, 612], 's7', '⑦ 錄音', '存成檔案', 'below', 'middle', 'out'],
  ],
  zones: [[[6, 6], [112, 6], [112, 176], [6, 176]], [[288, 6], [394, 6], [394, 72], [288, 72]], [[6, 574], [180, 574], [180, 656], [6, 656]],
    [[122, 6], [278, 6], [278, 82], [394, 82], [394, 656], [190, 656], [190, 564], [6, 564], [6, 186], [122, 186]]],
  host: null,
  song: [200, 40], room: { gate: [200, 150], songPos: 'below', p: {
    left: [[62, 40], [36, 40], [36, 150], [189, 150]], right: [[103, 612], [128, 612], [128, 150], [189, 150]],
    report: [[78, 40], [192, 40]], follow: [[208, 40], [321, 40]], rec: [[211, 150], [272, 150], [272, 612], [296, 612]],
  } },
  time: { gate: [200, 312], meet: [200, 230], songPos: 'over', p: {
    ask: [[200, 219], [200, 180], [36, 180], [36, 40], [61, 40]],
    mic: [[70, 48], [70, 230], [189, 230]], deaf: [[70, 48], [70, 62]], robot: [[330, 48], [330, 230], [211, 230]],
    pos: [[78, 40], [192, 40]], rpos: [[322, 40], [208, 40]], est: [[200, 49], [200, 110], [290, 110], [290, 312], [211, 312]],
    got: [[200, 240], [200, 301]], use: [[200, 323], [200, 391]],
  } },
  state: { gate: [200, 150], p: {
    left: [[62, 40], [36, 40], [36, 150], [189, 150]], right: [[103, 612], [128, 612], [128, 150], [189, 150]],
    robot: [[330, 48], [330, 150], [211, 150]], late: [[200, 481], [200, 510], [95, 580]],
  } },
  duo: { gate: [264, 470], b: [350, 470], bPos: 'over', p: {
    b: [[342, 470], [275, 470]], up: [[253, 470], [211, 470]],
    hearL: [[200, 480], [200, 510], [95, 580], [95, 603]], hearR: [[200, 480], [200, 510], [305, 580], [305, 603]],
  }, zones: [[[6, 6], [112, 6], [112, 176], [6, 176]], [[288, 6], [394, 6], [394, 72], [288, 72]], [[6, 574], [180, 574], [180, 656], [6, 656]], [[310, 428], [394, 428], [394, 500], [310, 500]],
    [[122, 6], [278, 6], [278, 82], [394, 82], [394, 418], [300, 418], [300, 510], [394, 510], [394, 656], [190, 656], [190, 564], [6, 564], [6, 186], [122, 186]]] },
};

// ── 房間的狀態：左邊是放歌的手機（通常就是歌手），右邊是聽眾 ──
let now = 'main';   // 目前疊上哪一題；main＝只有主線
let base = null;    // 首頁給的版面：{ W, H, tall, T }
const S = { left: '小安', right: '小柏', free: false, song: 1, paused: false, rec: false };
let D, Q, T, els = {}, run = 0;   // D 版面、Q 這一題在這個版面的線與位置

const VERBS = {
  mic: (side) => (S.free ? '拿麥克風' : side === 'left' ? '放下麥克風' : '接手麥克風'),
  song: () => '換歌', pause: () => (S.paused ? '繼續播' : '暫停'), rec: () => (S.rec ? '停止錄音' : '開始錄音'),
};
const SHORT = { mic: (side) => (S.free ? '拿麥' : side === 'left' ? '放下' : '接手'), song: () => '換歌', pause: () => (S.paused ? '繼續' : '暫停'), rec: () => (S.rec ? '停錄' : '錄音') };

// 主機怎麼回答：ok、一句理由、通過後走哪幾段
function answer(side, verb) {
  const me = S[side], singer = S.left, L = side === 'left';
  const loop = ['back', 'report', 'follow'];
  if (verb === 'rec') return { ok: true, go: ['rec'], t: `${S.rec ? '房間裡誰都能停止錄音' : '房間能錄音的時候，誰都能開始'}，不必是歌手。中途換人唱，錄音也不會斷。` };
  if (verb === 'mic') {
    if (L && !S.free) return { ok: true, go: [], at: 'E3', t: `麥克風空出來了，聽眾那邊也多了「換歌」。歌${S.paused ? '還是停著' : '繼續放'}。如果是斷線，主機預設等 5 秒，沒回來才收走麥克風。` };
    if (L) return { ok: true, go: [], at: 'E1', t: `麥克風空著，${me}的麥克風打開後就拿到。人聲晚多少，要重新量。` };
    if (S.free) return { ok: true, go: [], swap: true, at: 'E1', t: `麥克風空著，${me}的麥克風打開後就拿到。歌的進度接著改由${me}的手機決定，人聲晚多少也要重新量。` };
    return { ok: true, go: [], swap: true, at: 'E2', t: `${me}確認要接手，麥克風也真的打開了，主機才換人；打不開的話，${singer}照唱。人聲晚多少，要重新量。` };
  }
  if (verb === 'song') {
    if (S.free) return { ok: true, go: loop, t: `沒人唱的時候，誰都能換歌。${L ? '這支' : singer + '的'}手機正在放歌，所以由它先換，回報進度，Robot 再跟上。` };
    return { ok: true, go: loop, t: '拿著麥克風的人決定放什麼歌。手機先換，把進度回報主機，Robot 再跟上。' };
  }
  return { ok: true, go: loop, t: `歌是從這支手機放的，所以只有這裡有暫停。它先${S.paused ? '繼續播' : '停'}，把進度回報主機，Robot 再跟上。` };
}
function apply(side, verb, a) {
  if (!a.ok) return;
  if (verb === 'rec') S.rec = !S.rec;
  else if (verb === 'song') { S.song += 1; S.paused = false; }
  else if (verb === 'pause') S.paused = !S.paused;
  else if (side === 'left') S.free = !S.free;
  else { [S.left, S.right] = [S.right, S.left]; S.free = false; }
}


// ── 量法的狀態 ──
const V = { speaker: true, used: null, probe: null, rec: false };   // probe：null 還沒放、ok、fail
const MS = { est: 140, probe: 195, song: 190 };
const USED = { est: '估算', probe: '提示音', song: '比歌曲' };
// 回傳：段落（同一組同時走）、停在哪、理由、通過後用哪個值
function measure(how) {
  const has = V.used;
  if (how === 'est') {
    const go = [['pos', 'rpos'], ['est']];
    if (has && has !== 'est') return { go, ok: false, h: '算出來了，先當備用', t: `已經有實際量到的 ${MS[has]} ms。估算會繼續算，量到的值不能用時才換上。` };
    return { go, ok: true, use: 'est', h: `先用估算，約 ${MS.est} ms`, t: `手機和 Robot 都一直回報播到第幾秒，一比就有答案，也不靠麥克風聽。但${V.speaker ? '聲音從喇叭到麥克風' : '聲音在耳機那頭'}花的時間它看不到，所以只是估算。` };
  }
  if (how === 'probe') {
    if (V.rec) return { go: [], ok: false, h: '現在不放', t: '正在錄音，放提示音會錄進去，要等錄完。這段時間可以改用「比同一首歌」。' };
    if (V.probe === 'fail') return { go: [], ok: false, h: '不再放了', t: '這次收音已經試過三次，都聽不到。' };
    if (V.probe === 'ok' || has === 'song') return { go: [], ok: false, h: '不用再放', t: '這次收音已經有量到的結果。' };
    if (!V.speaker) return { go: [['ask'], ['deaf']], cut: true, after: () => { V.probe = 'fail'; }, ok: false, h: '麥克風聽不到', t: `提示音只在耳機裡響。主機最多試三次，都聽不到就放棄${has ? '，繼續用估算' : ''}，換「比同一首歌」試試。` };
    return { go: [['ask'], ['mic'], ['robot'], ['got']], ok: true, use: 'probe', after: () => { V.probe = 'ok'; }, h: `量到 ${MS.probe} ms`, t: '主機請手機放三個音，聽它繞回來花多久；Robot 那邊也放一次。兩邊相減，再算進兩台播放器的時間差。' };
  }
  if (has === 'song') return { go: [], ok: false, h: '已經在用', t: '確認之後，主機每 30 秒再比一次，連兩次都往同一邊偏才改。' };
  if (!V.probe && !V.rec) return { go: [], ok: false, h: '還沒輪到', t: '提示音比較快，所以先放。量到了，或試三次放棄了，才開始比歌曲。' };
  if (!V.speaker) return { go: [['deaf', 'robot']], cut: true, ok: false, h: '沒有東西可以比', t: `歌只在耳機裡，沒有漏進麥克風。${has ? '主機繼續用估算' : '主機只剩估算可用'}；這支麥克風以前量過的話，就拿以前學到的差補上。` };
  return { go: [['mic', 'robot'], ['got']], ok: true, use: 'song', h: `確認 ${MS.song} ms`, t: `喇叭放的歌會漏進麥克風，拿它和 Robot 的伴奏比，看晚多少。連續三次相差不超過 25 ms 才確認${has ? `，換掉原本的 ${MS[has]} ms` : ''}。` };
}

// ── 出問題：主機整理成一份，附上誰能處理 ──
let trouble = null;
const TROUBLE = {
  drop: { b: '斷線', from: 'left', msg: 'Mic 重新連線中', off: true, t: '手機會自己重連，不用按什麼；主機預設等 5 秒，沒回來才收走麥克風。這段時間人聲會缺，歌照放。' },
  loud: { b: '麥克風太大聲', from: 'left', msg: 'Mic 太大聲', t: '要歌手自己把麥克風的音量調低。聽眾也看得到這句，但不用做什麼。' },
  video: { b: '影片播不了', from: 'robot', stop: true, robot: '播不了這支', msg: 'Robot 無法播放這支影片', t: '請能換歌的人換一個版本。沒有伴奏，先不能開始錄音。' },
  gone: { b: '播放頁斷線', from: 'robot', stop: true, robot: '沒有連線', msg: 'Robot 播放端未連線', t: '房間裡的人修不了，要架設主機的人處理。好了之前，先不能開始錄音。' },
  slow: { b: '網路變慢', from: null, msg: '緩衝中…' },
};
const seen = (x) => `${x.off ? '還連著的人' : '大家'}都看到「${x.msg}」`;
function report(k) {
  const x = TROUBLE[k];
  if (trouble === k) { trouble = null; return { go: x.from ? [[x.from]] : [], then: x.from ? ['back', 'tell'] : [], ok: true, h: '恢復正常', t: x.from ? '主機送出新的狀態，每個人頁面上的提示就消失。' : '這位聽眾的頁面自己接回最新的聲音。' }; }
  trouble = k;
  if (!x.from) return { go: [['late']], cut: 'late', ok: false, h: '只有這位聽眾知道', t: '主機不把這算成房間的問題。跟不上的聲音只對這位略過，其他聽眾和錄音都不受影響。' };
  return { go: [[x.from]], then: x.off ? ['tell'] : ['back', 'tell'], ok: true, mark: '!', h: seen(x), t: x.t };
}

// ── 兩個人一起唱 ──
const U = { free: false, duo: false, lead: false, ask: false };   // ask：剛問過聽不聽得到
function duet(v) {
  U.ask = false;
  if (v === 'mic') {
    U.free = !U.free; const was = U.duo; if (U.free) U.duo = U.lead = false;
    if (!U.free) return { go: [], h: '小安拿著主麥克風', t: '現在小柏可以加入了。' };
    return { go: [], h: was ? '合唱也結束了' : '主麥克風空著', t: was ? '小柏不會自動遞補成主唱，要唱得自己拿主麥克風。' : '沒有主唱，就不能加入合唱。' };
  }
  if (v === 'join') {
    if (U.duo) { U.duo = U.lead = false; return { go: [], h: '小柏退出了', t: '小安照唱，什麼都不用重來。' }; }
    if (U.free) return { go: [['b']], ok: false, h: '主機擋下', t: '副麥克風要跟著主唱。現在沒人拿主麥克風，所以不能加入。' };
    U.duo = true;
    return { go: [['b'], ['up']], ok: true, h: '小柏加入了', t: '不用等小安同意。小柏的聲音走自己的線，也自己量晚多少，到 ⑥ 才和小安相加。小柏只管唱，換歌還是小安決定。' };
  }
  if (v === 'late') {
    if (!U.duo) return { go: [], h: '小柏還沒加入', t: '先按「加入合唱」。' };
    U.lead = true;
    return { go: [['lead']], ok: true, h: '讓小柏的歌提早放', t: '主機先連續四次確認小柏手機的歌現在提早多少。這時還晚超過 100 ms，才請手機把歌再提早，小柏自然早點唱。小安不受影響。' };
  }
  if (!U.duo) return { go: [], h: U.free ? '現在沒有人在唱' : '現在只有小安在唱', t: '等小柏加入，再按一次看看。' };
  U.ask = true;
  return { go: [], now: true, then: ['hearL', 'hearR'], h: v === 'hearB' ? '小安聽不到小柏' : '小柏聽不到小安', t: `${v === 'hearB' ? '小安' : '小柏'}正在唱，頁面會把房間的聲音關掉。兩個人合在一起的聲音，只有聽眾和錄音聽得到。` };
}

// ── 畫圖 ──
const f = (n) => n.toFixed(1);
function round(pts, r) {
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [a, b, c] = [pts[i - 1], pts[i], pts[i + 1]];
    const k = (p) => { const l = Math.hypot(p[0] - b[0], p[1] - b[1]) || 1, q = Math.min(r, l / 2) / l; return `${f(b[0] + (p[0] - b[0]) * q)} ${f(b[1] + (p[1] - b[1]) * q)}`; };
    d += `L${k(a)}Q${f(b[0])} ${f(b[1])} ${k(c)}`;
  }
  const e = pts[pts.length - 1]; return d + `L${f(e[0])} ${f(e[1])}`;
}
const poly = (pts, r) => { const m = [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2]; return round([m, ...pts.slice(1), pts[0], m], r) + 'Z'; };

// 每一題要亮的站、按鈕和文字
const MODES = {
  room: {
    head: ['誰能唱、誰能換歌？', '主麥克風只有一支，看誰拿著。人名旁邊是各自看得到的按鈕。'],
    on: ['phone', 'robot', 'aud', 's7'],
    idle: () => (S.free ? ['麥克風空著', '現在兩邊都能換歌。歌還是從左邊那支手機放，所以暫停只在那裡。'] : [`${S.left}拿著麥克風`, `${S.right}的頁面看得到在放什麼歌，但沒有換歌和暫停。`]), texts: roomTexts, groups: ['left', 'right'],
  },
  time: {
    head: ['晚多少是怎麼量的？', '有三種量法，各有限制。先選手機怎麼放歌，再逐一試試。'],
    on: ['phone', 'robot', 's7', 's3', 's4', 's5'],
    idle: () => ['還不知道晚多少', '從「比播放位置」開始試。數字只是舉例。'], texts: timeTexts, groups: ['cond', 'taking', 'how'],
  },
  state: {
    head: ['出問題時，誰會知道？', '主機整理各處的狀況，送給房間裡每個人。選一種狀況試試。'],
    on: ['phone', 'robot', 'aud', 's7'],
    idle: () => (trouble ? [TROUBLE[trouble].from ? seen(TROUBLE[trouble]) : '只有這位聽眾知道', '按「恢復」回到正常。'] : ['現在一切正常', '畫面只說發生什麼事、該怎麼辦，詳細的數字另外留給工程師。']),
    texts: stateTexts, groups: ['sPhone', 'sRobot', 'sAud'],
  },
  duo: {
    head: ['兩個人一起唱呢？', '合唱預設關著，架設的人打開後，房間多一支副麥克風。先讓小柏加入。'],
    on: ['phone', 'robot', 'aud', 's6', 's7'],
    idle: () => [U.free ? '主麥克風空著' : U.duo ? '小安和小柏一起唱' : '只有小安在唱', ''], texts: duoTexts, groups: ['duoA', 'duoB'],
  },
};

// 回傳手機上比一個螢幕多出來的高度；首頁把開場區塊加高這麼多，往下捲就看得到
function build() {
  const { W, H, tall } = base, m = MODES[now];
  D = tall ? MOB : DESK; Q = D[now];
  root.classList.toggle('is-tall', tall); head.classList.toggle('is-tall', tall); root.classList.remove('is-free');
  for (const k in groups) { const home = tall ? rows : root; if (groups[k].parentNode !== home) home.append(groups[k]); groups[k].hidden = !m.groups.includes(k); groups[k].style.cssText = ''; }
  if (tall && say.parentNode !== head) head.append(say); else if (!tall && say.parentNode !== root) root.append(say);
  if (tall) say.style.cssText = '';
  m.texts?.();
  let full = H;
  if (tall) {   // 地圖至少 460 高；回覆放在按鈕正下方，不會捲出畫面
    const top = head.getBoundingClientRect().bottom - stick.getBoundingClientRect().top + 34, ml = 12;
    full = Math.max(H, Math.ceil(top + 504));
    const bot = full - 44, sy = Math.min((W - ml * 2) / D.w, (bot - top) / D.h), sx = Math.min((W - ml * 2) / D.w, sy * 1.35);
    const ox = (W - D.w * sx) / 2, oy = top + (bot - top - D.h * sy) / 2;
    T = ([x, y]) => [ox + x * sx, oy + y * sy];
  } else T = base.T;
  const sy = T([0, 1])[1] - T([0, 0])[1];
  svg.setAttribute('viewBox', `0 0 ${W} ${full}`); svg.style.height = `${full}px`; svg.replaceChildren(); els = { txt: {} };
  const M = (pts) => 'M' + pts.map(T).map((p) => p.map(f).join(' ')).join('L');
  for (const z of Q.zones ?? D.zones) mk('path', { d: poly(z.map(T), 10), class: 'zone' }, svg);
  if (D.host) { const [x, y] = T(D.host); mk('text', { x, y, class: 'zone-name' }, svg, 'Relay 主機'); }
  for (const d of D.dash) mk('path', { d: M(d), class: 'm-dash' }, svg);
  mk('path', { d: M(D.voice), class: 'route voice' }, svg); mk('path', { d: M(D.back), class: 'route back' }, svg);
  for (const d of D.out) mk('path', { d: M(d), class: 'm-out' }, svg);
  for (const t of D.taps) { const [cx, cy] = T(t); mk('circle', { cx, cy, r: 5, class: 'm-tap' }, svg); }
  els.p = {};
  // 沿著主線走的段不另外畫底線
  for (const k in Q.p) { els.p[k] = round(Q.p[k].map(T), 12); if (!['mic', 'deaf', 'robot', 'got', 'use', 'late', 'hearL', 'hearR'].includes(k)) mk('path', { d: els.p[k], class: 'cmd' }, svg); }
  const rev = (k) => Q.p[k] && round(Q.p[k].map(T).reverse(), 12);
  els.p.back = rev('left'); els.p.tell = rev('right'); els.p.lead = rev('b');
  if (now === 'duo') els.b = ['b', 'up'].map((k) => mk('path', { d: els.p[k], class: 'route-b' }, svg));
  els.fx = mk('g', {}, svg);
  for (const [at, id, name, sub, pos, a, tone] of D.st) {
    const on = m.on.includes(id), [x, y] = T(at);
    if (tone) mk('circle', { cx: x, cy: y, r: 6, class: `m-dot ${tone}${on ? ' on' : ''}` }, svg);
    if (!on && (tall || (id === 's5' && sy < .97))) continue;   // 縮小時讓位給主機的回覆
    let ps = pos, an = a, lx = x, ly = y;
    if (tall && (id === 'phone' || id === 'robot')) ps = 'over';
    if (now === 'time' && id === 's5' && !tall) ps = 'below';
    if (now === 'duo' && id === 's6') { ps = tall ? 'left' : 'above'; an = 'middle'; }
    if (now === 'time' && tall && id === 's4') ps = 'left';
    if (now === 'time' && tall && id === 's3') { ps = 'right'; ly = y + 22; lx = x - 4; }
    label(id, lx, ly, name, on ? sub : '', ps, an, on ? '' : ' far');
  }
  if (Q.songPos) {
    const [px, py] = T(D.song); mk('circle', { cx: px, cy: py, r: 6, class: 'm-dot ink on' }, svg);
    label('song', px, py, '歌曲進度', '', Q.songPos, 'middle', '');
  }
  if (Q.b) {
    const [bx, by] = T(Q.b); mk('circle', { cx: bx, cy: by, r: 6, class: 'm-dot voiceb on' }, svg);
    label('b', bx, by, '小柏', '', Q.bPos, tall ? 'middle' : 'start', '');
  }
  const [gx, gy] = T(Q.gate);
  els.gate = mk('circle', { cx: gx, cy: gy, r: 10, class: 'gate' }, svg); els.mark = mk('path', { class: 'gate-mark', transform: `translate(${f(gx)} ${f(gy)})` }, svg);
  if (Q.meet) { const [cx, cy] = T(Q.meet); mk('circle', { cx, cy, r: 6, class: 'm-dot ink on' }, svg); }
  if (tall && (now === 'room' || now === 'state')) label('gate', gx, gy, now === 'room' ? '主機的房間' : '主機整理狀態', '', 'below', 'middle', '');
  if (now === 'duo') label('gate', gx, gy, '小柏的時間軸', '', tall ? 'below' : 'right', 'middle', '');
  if (!tall) {
    const put = (el, at, right) => { const [x, y] = T(at); el.style.cssText = `${right ? `right:${f(W - x)}px` : `left:${f(x)}px`};top:${f(y)}px`; };
    for (const k in Q.verbs) put(groups[k], Q.verbs[k], Q.verbs[k][2]);
    const [x0, y0, x1, skip = 0] = Q.say, [l, t] = T([x0, y0]), [e] = T([x1, 0]);
    say.style.cssText = `left:${f(l)}px;top:${f(t + skip)}px;width:${f(Math.min(e - l, 380))}px`;
  }
  m.texts();
  return full - H;
}
function label(id, x, y, name, sub, pos, a, cls) {
  let nx = x, ny = y - 32, sy = y - 13, an = a || 'middle';
  if (pos === 'below') { ny = y + 28; sy = y + 46; }
  if (pos === 'over') { ny = y - 14; sy = -99; }
  if (pos === 'left' || pos === 'right') { const k = pos === 'right' ? 1 : -1; ny = y - 2; sy = y + 17; nx = x + 14 * k; an = k > 0 ? 'start' : 'end'; }
  if (a === 'start' && pos !== 'right') nx -= 6; if (a === 'end') nx += 6;
  const n = mk('text', { x: f(nx), y: f(ny), 'text-anchor': an, class: 'm-name' + cls }, svg, name);
  const s = mk('text', { x: f(nx), y: f(sy), 'text-anchor': an, class: 'm-sub' }, svg, sub);
  els.txt[id] = [n, s];
}
const set = (id, n, s) => { const t = els.txt?.[id]; if (t) { t[0].textContent = n; t[1].textContent = s; } };
function roomTexts() {
  const tall = D === MOB;
  root.classList.toggle('is-free', S.free);
  set('phone', S.left, S.free ? '手機還在放歌' : '拿著麥克風'); set('aud', S.right, tall ? '' : '在聽');
  set('robot', 'Robot', S.paused ? '跟著停' : `跟著播第 ${S.song} 首`);
  set('song', '歌曲進度', S.paused ? `第 ${S.song} 首，停著` : `第 ${S.song} 首，播放中`);
  set('s7', '⑦ 錄音', S.rec ? '錄音中' : '沒在錄');
  for (const side of ['left', 'right']) {
    const g = groups[side];
    g.querySelector('.who').innerHTML = `${S[side]}<small>${side === 'right' ? '在聽' : S.free ? '在放歌' : '在唱'}</small>`;
    for (const b of g.querySelectorAll('button')) { const v = b.dataset.v, full = VERBS[v](side); if (side === 'right') b.hidden = v === 'pause' || (v === 'song' && !S.free); b.textContent = tall ? SHORT[v](side) : full; b.setAttribute('aria-label', `${S[side]}：${full}`); }
  }
}
function timeTexts() {
  set('phone', '手機', V.speaker ? '用喇叭放歌' : '歌手戴耳機'); set('robot', 'Robot', '播同一首歌'); set('song', '歌曲進度', '兩邊播到第幾秒');
  set('s3', '③ 測量', ''); set('s4', '④ 採用', V.used ? `用${USED[V.used]}的值` : '還沒有值'); set('s5', '⑤ 對齊', V.used ? `往前讀 ${MS[V.used]} ms` : '還沒有目標');
  set('s7', '⑦ 錄音', V.rec ? '錄音中' : '沒在錄');
  groups.cond.querySelector('.who').innerHTML = `條件<small>${V.speaker ? '喇叭' : '耳機'}${V.rec ? '，錄音中' : ''}</small>`;
  groups.cond.querySelector('button').textContent = V.speaker ? '改戴耳機' : '改用喇叭';
  groups.taking.querySelector('button').textContent = V.rec ? '停止錄音' : '開始錄音';
}

const who = (g, name, note) => { groups[g].querySelector('.who').innerHTML = `${name}<small>${note}</small>`; };
function stateTexts() {
  const x = trouble && TROUBLE[trouble], all = x?.from, tall = D === MOB;
  const singer = x?.off ? '重新連線中' : all ? '看到提示' : '頁面正常', robot = x?.robot ?? '放伴奏';
  set('phone', '歌手', singer); set('aud', '聽眾', tall ? '' : all ? '看到提示' : x ? x.msg : '頁面正常'); set('robot', 'Robot', robot);
  set('s7', '⑦ 錄音', x?.stop ? '先不能開始' : '可以錄');
  who('sPhone', '歌手', x?.off ? '重連中' : all ? '看得到' : '正常'); who('sRobot', 'Robot', robot); who('sAud', '聽眾', all ? '看得到' : x ? '緩衝中' : '正常');
  // 出事的那顆留著名字，旁邊多一個「恢復」
  for (const g of ['sPhone', 'sRobot', 'sAud']) for (const b of groups[g].querySelectorAll('button')) {
    const hit = b.dataset.v === trouble, name = TROUBLE[b.dataset.v].b;
    b.classList.toggle('is-trouble', hit); b.dataset.say = hit ? `${name}，恢復` : name;
    b.innerHTML = hit ? `<b>${name}</b><span>恢復</span>` : name; b.setAttribute('aria-label', b.dataset.say);
  }
}
function duoTexts() {
  const tall = D === MOB;
  root.classList.toggle('is-free', U.free);
  set('phone', '小安', U.ask ? '聽不到小柏' : U.free ? '放下麥克風了' : '主麥克風'); set('aud', '聽眾', tall ? '' : U.duo ? '聽到兩個人' : U.free ? '只聽到歌' : '聽到小安');
  set('robot', 'Robot', '放伴奏'); set('b', '小柏', U.ask ? '聽不到小安' : U.duo ? '副麥克風' : '還沒加入');
  set('s6', '⑥ 混音', U.duo ? '兩人加伴奏' : U.free ? '只有伴奏' : '小安加伴奏'); set('s7', '⑦ 錄音', U.duo ? '會收進兩個人' : '');
  set('gate', '小柏的時間軸', tall ? '' : !U.duo ? '還沒有聲音' : U.lead ? '歌提早放了' : '自己量、自己對齊');
  for (const e of els.b ?? []) e.classList.toggle('is-on', U.duo);
  who('duoA', '小安', U.ask ? '聽不到' : U.free ? '放下了' : '主麥克風'); who('duoB', '小柏', U.ask ? '聽不到' : U.duo ? '副麥克風' : '還沒加入');
  groups.duoA.querySelector('[data-v=mic]').textContent = U.free ? '拿麥克風' : '放下麥克風';
  groups.duoB.querySelector('[data-v=join]').textContent = U.duo ? '退出' : '加入合唱';
}

// ── 按鈕 ──
const groups = {};
function group(key, side, who, list, on) {
  const g = document.createElement('div'); g.className = `verbs ${side}`; g.dataset.g = key; g.setAttribute('role', 'group');
  g.innerHTML = who ? '<span class="who" aria-hidden="true"></span>' : '';
  for (const [v, t] of list) { const b = document.createElement('button'); b.type = 'button'; b.dataset.v = v; b.textContent = t; b.addEventListener('click', () => on(v, b)); g.append(b); }
  return (groups[key] = g);
}
for (const side of ['left', 'right']) group(side, side, true, [['mic', ''], ['song', ''], ['pause', ''], ['rec', '']], (v, b) => press(side, v, b));
group('cond', 'left', true, [['ear', '']], () => { V.speaker = !V.speaker; V.used = null; V.probe = null; run++; rest(); timeTexts(); tell(V.speaker ? '改用喇叭，重新來一次' : '戴上耳機，重新來一次', '還不知道晚多少。三種量法再試一遍。'); });
group('taking', 'right', false, [['rec', '']], () => { V.rec = !V.rec; run++; rest(); timeTexts(); tell(V.rec ? '開始錄音' : '停止錄音', V.rec ? '再試試三種量法，看哪一種現在不能用。' : '提示音又可以放了。'); });
group('how', 'row', true, [['est', '比播放位置'], ['probe', '放提示音'], ['song', '比同一首歌']], (v, b) => tryHow(v, b));
groups.how.querySelector('.who').textContent = '量法';

for (const [g, side, list] of [['sPhone', 'left', ['drop', 'loud']], ['sRobot', 'left', ['video', 'gone']], ['sAud', 'right', ['slow']]]) group(g, side, true, list.map((k) => [k, TROUBLE[k].b]), (v, b) => play(b, () => report(v)));
group('duoA', 'left', true, [['mic', ''], ['hearB', '聽到小柏嗎']], (v, b) => play(b, () => duet(v)));
group('duoB', 'row', true, [['join', ''], ['late', '晚太多'], ['hearA', '聽到小安嗎']], (v, b) => play(b, () => duet(v)));

function rest() {
  els.fx?.replaceChildren(); els.gate?.setAttribute('class', 'gate'); els.mark?.setAttribute('d', '');
  for (const b of stick.querySelectorAll('.verbs .is-on')) b.classList.remove('is-on');
}
// 每個動作的回答可以接到哪一幕、哪一顆 ◇（題號或 ◇ 編號）；只放真的講同一件事的。
// 拿麥、接手、放下要看當時的狀態，◇ 寫在 answer() 的 at
const GO = {
  room: { song: ['a3', 'room-control'], pause: [null, 'room-control'], rec: ['k1', 'take-start'] },
  time: { est: ['m8', 'ms-fallback'], probe: ['m2', 'ms-sum'], song: ['m6', 'ms-k-score'] },
  state: { drop: [null, 'E4'], gone: [null, 'bk-restart'], slow: ['x4', 'listen-late'] },
  duo: { join: () => U.duo && [null, 'duet-mic'] },
};
function tell(head, text, go) {
  $('#sayHead').textContent = head; $('#sayText').textContent = text;
  const [scene, node] = go || [];
  $('#sayGo').replaceChildren(...[[scene, 'story.html', '看動畫 →'], [node, 'atlas.html', '看怎麼判斷 →']].filter(([to]) => to).map(([to, page, t]) => {
    const a = document.createElement('a'); a.href = withFrom(`${page}#${to}`, now); a.textContent = t; return a;
  }));
}
function stamp(ok, mark) {
  els.gate.setAttribute('class', `gate ${ok ? 'is-yes' : 'is-no'}`);
  els.mark.setAttribute('d', mark === '!' ? 'M0 -5V1M0 4.6V4.7' : ok ? 'M-4.5 0.5L-1.5 3.5L4.5 -3' : 'M-3.5 -3.5L3.5 3.5M3.5 -3.5L-3.5 3.5');
}

function trace(d, id) {
  const p = mk('path', { d, class: 'cmd-go' }, els.fx), len = p.getTotalLength();
  const tip = () => { const a = p.getPointAtLength(len), b = p.getPointAtLength(len - 6), an = Math.atan2(a.y - b.y, a.x - b.x) * 180 / Math.PI; mk('path', { d: 'M-8 -5L0 0L-8 5', class: 'cmd-tip', transform: `translate(${f(a.x)} ${f(a.y)}) rotate(${f(an)})` }, els.fx); };
  if (reduce.matches) { tip(); return Promise.resolve(); }
  const dot = mk('circle', { r: 6, class: 'dot' }, els.fx), ms = Math.min(900, Math.max(320, len * 1.1)), t0 = performance.now();
  p.style.strokeDasharray = `0 ${len + 50}`;
  return new Promise((ok) => { const step = (now) => {
    if (id !== run) return ok();
    const k = Math.min(1, Math.max(0, now - t0) / ms), e = k * k * (3 - 2 * k), q = p.getPointAtLength(len * e);
    p.style.strokeDasharray = `${len * e} ${len + 50}`; dot.setAttribute('cx', q.x); dot.setAttribute('cy', q.y);
    if (k < 1) requestAnimationFrame(step); else { dot.remove(); tip(); ok(); }
  }; requestAnimationFrame(step); });
}
const wait = (ms) => new Promise((r) => setTimeout(r, reduce.matches ? 0 : ms));

async function press(side, verb, btn) {
  const id = ++run; rest(); roomTexts();   // 上一個動作若被打斷，先把字補到最新狀態
  const a = answer(side, verb), who = S[side], what = VERBS[verb](side);
  btn.classList.add('is-on');
  tell(`${who}按了「${what}」`, '');
  await trace(els.p[side], id); if (id !== run) return;
  stamp(a.ok);
  // 主機已經答應，狀態就此成立；後面的動畫被打斷也不會漏掉
  const old = { left: S.left, right: S.right };
  apply(side, verb, a);
  tell(a.ok ? '主機答應' : '主機擋下', a.t, a.at ? [null, a.at] : GO.room[verb]);
  if (a.swap) { await swap(old, id); if (id === run) { roomTexts(); btn.classList.remove('is-on'); } return; }
  if (verb === 'mic' || verb === 'rec') { if (verb === 'rec') { await trace(els.p.rec, id); if (id !== run) return; } roomTexts(); return; }
  for (const k of a.go ?? []) { await wait(120); if (id !== run) return; await trace(els.p[k], id); if (id !== run) return; if (k === 'report') roomTexts(); }
  roomTexts();
}
// 換人：兩個名字交換位置。左邊永遠是唱歌的那支手機
async function swap(old, id) {
  const a = els.txt.phone[0], b = els.txt.aud[0];
  if (reduce.matches || D === MOB) return;
  const p = a.getBBox(), q = b.getBBox(), dx = q.x - p.x, dy = q.y - p.y;
  els.txt.phone[1].textContent = ''; els.txt.aud[1].textContent = '';
  const o = { duration: 700, easing: 'cubic-bezier(.4,0,.2,1)' };
  await Promise.all([a.animate([{ transform: 'none' }, { transform: `translate(${dx}px,${dy}px)` }], o).finished, b.animate([{ transform: 'none' }, { transform: `translate(${-dx}px,${-dy}px)` }], o).finished]).catch(() => {});
}

// 按一個動作：線索沿原本的路走，到了再顯示結果，然後走完後續
function tryHow(how, btn) { return play(btn, () => { const a = measure(how); a.after?.(); if (a.use) { V.used = a.use; a.then = ['use']; } return a; }); }
async function play(btn, decide) {
  const id = ++run, m = MODES[now], label0 = btn.dataset.say ?? btn.textContent; rest(); m.texts();   // 上一個動作若被打斷，先補到最新狀態
  const a = decide(); btn.classList.add('is-on');   // 結果先記下，動畫被打斷也不會漏掉
  if (a.go.length) tell(label0, '');
  for (const step of a.go) { await Promise.all(step.map((k) => trace(els.p[k], id))); if (id !== run) return; await wait(140); if (id !== run) return; }
  const go = GO[now][btn.dataset.v]; tell(a.h, a.t, typeof go === 'function' ? go() : go); if (a.now) m.texts();
  if (a.cut) {   // 聲音沒走到：在線的盡頭畫 ✕
    const q = Q.p[a.cut === true ? 'deaf' : a.cut].map(T), e = q[q.length - 1], c = q[q.length - 2], l = Math.hypot(e[0] - c[0], e[1] - c[1]) || 1;
    mk('path', { d: 'M-6 -6L6 6M6 -6L-6 6', class: 'cmd-tip', transform: `translate(${f(e[0] + (e[0] - c[0]) / l * 14)} ${f(e[1] + (e[1] - c[1]) / l * 14)})` }, els.fx);
  } else if (a.go.length && a.ok !== undefined) stamp(a.ok, a.mark);
  if (a.then?.length) await Promise.all(a.then.map((k) => trace(els.p[k], id)));
  if (id === run) m.texts();
}

// ── 給首頁用 ──
const idle = () => tell(...MODES[now].idle());
export const isQuestion = (m) => Object.hasOwn(MODES, m);
export const headOf = (m) => MODES[m].head;
export const current = () => now;
// 換題或改尺寸：重畫，回傳多出來的高度。main＝收起來
export function show(m, layout) {
  run++; now = m; base = layout;
  const open = m !== 'main'; root.hidden = !open; rows.hidden = say.hidden = !open;
  if (!open) { root.classList.remove('is-tall'); head.classList.remove('is-tall'); return 0; }
  idle(); const extra = build(); rest(); return extra;
}
