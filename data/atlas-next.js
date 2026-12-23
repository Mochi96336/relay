// 機制圖譜：整張地圖；人聲 A1–A15、測量 D1–D12、伴奏 B1–B7、會合 C0–C7、麥克風事件 E1–E4 都細做，E5–E14 是事件文字。
// 內容依 research/relay-decisions.md 第五至八段、第十一段，原始碼 Relay ca790fd。
// 骨架依 research/relay-structure.md（data/atlas-skeleton.js 由它轉出）。
// 案例依 research/relay-traces.json（scripts/trace-relay-decisions.mjs 以 Relay 實際程式碼重跑比對）；
// 每包走哪些出口是依紀錄推回的解讀，scripts 不驗證路徑，只驗證交出、遺失、遲到與混音結果。

export const COMMIT = 'ca790fd83978f6fbad87bf116d9ab94b48db214a';
export const REPO = 'https://github.com/Mochi96336/relay';
export const src = (file, a, b) => ({ file, a, b, href: `${REPO}/blob/${COMMIT}/${file}#L${a}${b ? `-L${b}` : ''}` });

// ── 地圖座標（世界座標＝縮放 1 時的 CSS px）────────────────────
// 事件軌上方留給 E1–E4 的問句，下方留給它們的出口
export const WORLD = { w: 5300, h: 2160 };
export const Y = { ev: 180, d: 620, d12: 880, a: 1300, cl: 1400, cm: 1570, cr: 1820, b: 1860 };

// 線：聲音線粗、測量側線虛線、事件軌細線
export const lanes = [
  { id: 'a', t: '人聲', rhythm: '手機每 20 ms 一包', y: Y.a, x0: 40, x1: 3600, cls: 'voice' },
  { id: 'b', t: '伴奏', rhythm: 'Robot 錄下播出的聲音', y: Y.b, x0: 40, x1: 3000, cls: 'backing' },
  { id: 'd', t: '測量：人聲晚多少', rhythm: '產生目標提前量', y: Y.d, x0: 40, x1: 2780, cls: 'measure' },
  { id: 'e', t: '事件', rhythm: '隨時發生，改變下面各線的狀態', y: Y.ev, x0: 40, x1: 4800, cls: 'event' },
];

// 遠看時的大字段落名
export const segments = [
  { t: '誰拿麥克風', x0: 100, x1: 1330, y: Y.ev, lane: 'e', on: true },
  { t: '手機收音與送出', x0: 260, x1: 940, y: Y.a, lane: 'a', on: true },
  { t: '主機收包', x0: 1000, x1: 2040, y: Y.a, lane: 'a', on: true },
  { t: '寫入人聲時間軸', x0: 2140, x1: 3080, y: Y.a, lane: 'a', on: true },
  { t: '混音讀取', x0: 3140, x1: 3600, y: Y.a, lane: 'a', on: true },
  { t: 'Robot 伴奏', x0: 340, x1: 1300, y: Y.b, lane: 'b', on: true },
  { t: '主機伴奏時間軸', x0: 1400, x1: 3060, y: Y.b, lane: 'b', on: true },
  { t: '提示音', x0: 400, x1: 1460, y: Y.d, lane: 'd', on: true },
  { t: '歌曲比對', x0: 1550, x1: 2380, y: Y.d, lane: 'd', on: true },
  { t: '控制混音', x0: 2470, x1: 2900, y: Y.d, lane: 'd', on: true },
  { t: '備援估算', x0: 60, x1: 560, y: Y.d12, lane: 'd', on: true },
  { t: '會合與輸出', x0: 3720, x1: 4400, y: Y.cm, lane: 'c', on: true },
  { t: '聽眾', x0: 4500, x1: 5240, y: Y.cl, lane: 'c', on: true },
  { t: '錄音', x0: 4500, x1: 5000, y: Y.cr, lane: 'c', on: true },
];

// 骨架 ◇ 的位置與短名（題目、出口文字取自結構文件）
export const layout = {
  A1: [320, Y.a], A3: [560, Y.a], A4: [800, Y.a],
  A5: [1060, Y.a], A6: [1310, Y.a], A7: [1540, Y.a], A8: [1760, Y.a], A9: [1980, Y.a], A10: [2210, Y.a], A11: [2430, Y.a], A12: [2650, Y.a],
  A13: [2980, Y.a], A14: [3220, Y.a], A15: [3460, Y.a],
  B1: [380, Y.b], B2: [620, Y.b], B3: [860, Y.b], B4: [1100, Y.b],
  B5: [1480, Y.b], B6: [2200, Y.b], B7: [3020, Y.b],
  C0: [3760, Y.cm], C1: [3980, Y.cm], C2: [4200, Y.cm],
  C3: [4540, Y.cl], C4: [4760, Y.cl], C5: [4980, Y.cl],
  C6: [4540, Y.cr], C7: [4760, Y.cr],
  D1: [420, Y.d], D2: [650, Y.d], D3: [880, Y.d], D4: [1110, Y.d], D5: [1340, Y.d],
  D6: [1570, Y.d], D7: [1800, Y.d], D8: [2030, Y.d], D9: [2260, Y.d],
  D10: [2490, Y.d], D11: [2720, Y.d], D12: [100, Y.d12],
};
export const eventX = { E1: 120, E2: 460, E3: 800, E4: 1140, E5: 1480, E6: 1820, E7: 2160, E8: 2500, E9: 2840, E10: 3180, E11: 3520, E12: 3860, E13: 4200, E14: 4540 };
export const tags = [
  { after: 'A11', x: 2540, phase: 2, t: '手機時鐘漂移修正', d: '累積滿一個樣本才調整一次（6.3）' },
  { after: 'A12', x: 2920, phase: 2, t: '80 Hz 低切', d: '寫入時就做，補音和測量用的也是低切過的聲音（6.5）' },
  { after: 'A13', x: 3135, phase: 3, feed: true, t: '提前量＝測量值（沒有就用估計值）− 歌手微調，限在 −2800～＋400 ms', d: '7.1；測量側線送來的目標提前量在這裡進來' },
  { after: 'A14', x: 3350, phase: 3, t: '增益 → 壓縮器（預設關）→ 3 ms 預看限幅器（−1 dBFS）', d: '8.2' },
];

// 細做段的兩個節奏
export const phases = [
  { from: 'A1', to: 'A4', t: '手機', rhythm: '每 128 個樣本寫一次；滿 20 ms 裝成一包、記下收音位置（A2）' },
  { from: 'A5', to: 'A9', t: '接收器', rhythm: '每收到一包；計時器也會來檢查' },
  { from: 'A10', to: 'A13', t: '人聲時間軸', rhythm: '每交出一包；補音在洞後那段寫入時' },
  { from: 'A14', to: 'A15', t: '混音讀取', rhythm: '每 20 ms 一格，比即時晚 600 ms' },
  { from: 'D1', to: 'D5', t: '提示音', rhythm: '先用提示音；手機和 Robot 各放一次，主機每次計時（約 250 ms）問一次；量到的值直接送去 D10', lane: 'd' },
  { from: 'D6', to: 'D9', t: '歌曲比對', rhythm: '提示音結束、歌在播時才開始；每窗兩邊各收 6 秒；D9 只在已有確認值時才驗證', lane: 'd' },
  { from: 'D10', to: 'D11', t: '控制混音', rhythm: '每次主機計時', lane: 'd' },
  { from: 'B1', to: 'B4', t: 'Robot 那台機器', rhythm: '播 YouTube、錄下播出的聲音、送進主機', lane: 'b' },
  { from: 'B5', to: 'B7', t: '主機伴奏時間軸', rhythm: '每收到一框；讀在混音位置本身，不提前', lane: 'b' },
  { from: 'C0', to: 'C2', t: '會合', rhythm: '每 20 ms 一格，比即時晚 600 ms', lane: 'c' },
];

// ── 細做的 ◇ ─────────────────────────────────────
// tier：main＝主故事；event＝事件軌上的判斷；once＝有條件才走到；guard＝保護，正常碰不到
// 出口（地圖、展開、案例共用這一份）：
//   id     main／skip／e0…／side，案例路徑用 `節點:id`
//   line   寫在線上的那一個（最常走的）；其餘列在 ◇ 下方
//   when → then   地圖上的短句：觸發條件 → 這個判斷做了什麼
//   effect drop＝這一份不用｜hold＝先留著｜on＝照樣或換方式往下｜hole＝時間軸留洞｜side＝側線
//   to     下一顆 ◇（null＝這包在這裡停下）；wire＝畫在地圖上的哪一段線
//   why／packet／later／timeline   展開時才出現：為什麼、這一包、後面的包、時間軸。只寫這個判斷當下決定的事
export const detailed = {
  A1: {
    short: '收音', kind: '選擇', tier: 'main', q: '麥克風有輸入嗎？',
    exits: [
      { id: 'main', line: true, when: '有', then: '寫進這一包', effect: 'on', to: 'A3', wire: 'seg:A1', packet: '超出 ±1 的樣本壓回 ±1，不是數字的樣本當 0', later: '剛從缺輸入恢復時，先用 2 ms 淡回，避免爆音' },
      { id: 'e0', when: '沒有，收音已開始過', then: '補零，時間照走', effect: 'on', to: 'A3', wire: 'seg:A1', why: '麥克風斷了或被系統拿走，但這段收音已經在算位置', packet: '先用 2 ms 從最後一個樣本淡到 0，再補零', timeline: '時間不縮：後面的聲音仍落在它真正的位置', later: '缺口累計起來，大約每 1 秒回報一次；回報可能讓手機重建收音' },
      { id: 'e1', when: '沒有，收音還沒開始', then: '不寫', effect: 'drop', to: null, why: '還沒有第一個樣本，沒有「位置」可以補', packet: '不裝包，也不算位置' },
    ],
    lead: '手機的收音程式每次拿到一小段麥克風樣本（128 個），就寫進正在累積的那一包。重點是「位置」：從收音開始算的第幾個樣本。就算麥克風暫時沒聲音進來，位置也照樣往前走，主機才能把後面的聲音放回正確的時間。',
    rules: [
      '有輸入：逐樣本寫入；不是有限數字的樣本當 0，超出 ±1 壓回 ±1。',
      '沒輸入、但收音已開始過：從最後輸出的樣本用 2 ms 淡到 0，之後補零；缺的量累計，約每 400 小段（48 kHz 約 1.07 秒）回報一次。',
      '恢復輸入時回報「已恢復」，並用 2 ms 淡回，避免接縫爆音。',
      '歌手安靜不算缺輸入：連續全零 2 秒只標「數位靜音」，聲音照送，也不重建收音。',
      '累積滿 20 ms 就把這一包交給頁面，並記下這包最舊那個樣本的收音時刻（給 A3 判斷新舊）。',
    ],
    src: [src('public/capture-worklet.js', 151, 191), src('public/capture-worklet.js', 300, 367)],
    clause: '1.1–1.4',
  },
  A3: {
    short: '派送前', kind: '關卡', tier: 'guard', q: '這包已經太舊嗎？',
    exits: [
      { id: 'main', line: true, when: '不舊', then: '往下', effect: 'on', to: 'A4', wire: 'seg:A3' },
      { id: 'e0', when: '最舊樣本超過 600 ms', then: '丟掉', effect: 'hole', to: null, why: '手機頁面卡住，收音程式交出來的包在頁面裡排了太久', packet: '不送，記「收音積壓」', timeline: '位置已經往前走，下一包照真正的位置送出，主機那邊留下一段真的洞', later: '不會把舊聲音往後挪、硬塞進現在' },
    ],
    lead: '收音程式在另一條執行緒，頁面忙的時候，包會在頁面裡排隊。排太久的包就算送到，也早就過了主機願意等的範圍；與其把舊聲音往後推，不如留下一段空白。',
    rules: [
      '這包最舊樣本的收音時刻，跟現在相差超過 600 ms（和主機的混音延遲同一個數）→ 丟掉。',
      '收音程式會標這包最舊樣本的時刻；舊版沒標，就用收音起點加上樣本位置推算；兩者都量不到才當作不舊、照送。',
      '丟掉之前，位置已經加上這一包的長度，所以下一包的位置會跳過去，主機看到的是一段缺口。',
      '同一處也在看收音有沒有卡住（缺輸入、樣本 1.5 秒不前進、從背景回來時樣本停了）；卡住時重建一次收音、換收音世代，要等有新聲音進來才補回這一次機會。',
    ],
    src: [src('public/capture-dispatch.js', 16, 53), src('public/app.js', 433, 463), src('public/mic-capture-recovery.js', 40, 80)],
    clause: '2.1、2.4',
  },
  A4: {
    short: '送出', kind: '選擇', tier: 'main', q: '這包送得出去嗎？',
    exits: [
      { id: 'main', line: true, when: '送出', then: '用掉序號、留副本', effect: 'on', to: 'A5', wire: 'seg:A4', packet: '帶著序號和位置上路；手機留一份副本（最多 128 包），主機要補就從這裡拿' },
      { id: 'e0', when: '塞住或斷線', then: '序號照用、留副本', effect: 'hold', to: 'A5', jump: true, why: '路線已經選好，只是這一刻送不出去', packet: '這包這次沒送出', later: '主機收到下一號時看到缺號；手機回報過支援補送、有路線可回、等待與額度條件符合，才會來要（A8）' },
      { id: 'e1', when: '路線還沒選好', then: '丟掉，不用序號', effect: 'hole', to: null, why: '剛開始的 1.5 秒在等 WebTransport；主機的接收器從選路前登記的序號開始收，這段本來就不在它能補的範圍', packet: '不送、不留副本', timeline: '位置照走，主機那邊是一段補不回來的洞' },
      { id: 'e2', when: '太大', then: '切小再送', effect: 'on', to: 'A4', jump: true, why: '路線允許的單包大小變小了', packet: '切成更小的幾包，各自用序號；切不了就丟掉，不留副本' },
    ],
    lead: '每包帶兩個號碼：序號（第幾包，給主機排順序、發現缺號）和位置（第幾個樣本，給主機放回時間軸）。序號只在主機「之後能補」時才用掉；補不回來的包不佔序號，免得主機白等。',
    rules: [
      '先依路線允許的大小切包，每段各自的位置＝這包位置＋段內偏移。',
      '送出 → 用掉序號並留副本；塞住或斷線、但路線已選 → 也用掉序號並留副本，讓主機看得見這個缺號。',
      '路線還沒選好（開頭最多 1.5 秒）→ 不用序號、不留副本，記為上行遺失。',
      '回報太大 → 依新的上限切小、放回最前面重送；切不了就丟，不留副本。',
      '路線：優先 WebTransport，不行改用 WebSocket；卡住 1 秒就降級，WebSocket 佇列裡超過 200 ms 的包丟掉。Opus 試驗預設關，平常送 PCM。',
    ],
    src: [src('public/app.js', 467, 529), src('public/audio-transport.js', 1492, 1534), src('public/audio-transport.js', 1364, 1385)],
    clause: '2.2、2.3、3.1、3.7',
  },
  A5: {
    short: '驗收', kind: '關卡', tier: 'main', q: '這包屬於這段收音嗎？',
    exits: [
      { id: 'main', line: true, when: '屬於', then: '往下', effect: 'on', to: 'A7', wire: 'seg:A5', packet: '往下排順序；新接收器的第一包先繞到 A6' },
      { id: 'e0', when: '來源沒資格', then: '不收', effect: 'drop', to: null, why: '不是目前發聲端的 WebSocket，或沒有這段收音票證的 WebTransport', packet: '連接收器都進不去' },
      { id: 'e1', when: '壞包或別段收音', then: '這一份不用', effect: 'drop', to: null, why: '解不開、不允許的 Opus、來源或收音世代不符', packet: '丟掉並記原因', later: '同一號之後若有合法的包在判定前趕到，仍可能用上' },
    ],
    lead: '接收器只處理一段收音。「收音世代」是手機每次重建收音時換的編號，同一個世代才算同一段收音。被擋下的只是這一份，不等於這一號就沒了。',
    rules: [
      '走 WebSocket 的包，要來自目前的發聲端；走 WebTransport 的包，要帶這段收音的票證。不符合就不收。',
      '進了接收器依序檢查：解不開 → 記「格式錯」；是 Opus 但這條收音不允許 → 丟；來源不對 → 丟；收音世代不對 → 丟。',
      '「同一號已在暫存」不在這裡查：要等接續舊接收器之後，在排順序時才查。',
    ],
    src: [src('src/mic-runtime.ts', 338, 356), src('src/audio-packet-receiver.ts', 359, 382)],
    clause: '5.0、5.2',
  },
  A6: {
    short: '接續', kind: '選擇', tier: 'once', q: '能接續舊接收器嗎？', once: '只有新建的接收器，在第一包判一次',
    exits: [
      { id: 'main', line: true, when: '能', then: '沿用舊狀態', effect: 'on', to: 'A7', wire: 'A6:spur', packet: '照舊接收器的下一包序號排', later: '舊接收器還在等的缺包、已暫存的包都留著' },
      { id: 'e0', when: '不能', then: '用註冊的起始序號', effect: 'on', to: 'A7', wire: 'A6:spur', why: '沒有 15 秒內的舊紀錄，或條件不符；註冊沒給起始序號才從這包開始', later: '舊接收器的暫存與缺包紀錄不帶過來' },
    ],
    lead: '換線時，主機多半直接保留原接收器，根本不會走到這裡。只有必須新建接收器時，才在它收到第一包時試著接上舊狀態，讓還在等的缺包和暫存不會憑空消失。',
    rules: [
      '同一人、同一收音世代、同取樣率的 v2 重連，主機直接保留原接收器，不走這一步。',
      '15 秒內同來源、同世代留有舊接收器的紀錄，而且這包不是序號 0、位置 0 的全新開頭，位置沒有倒退，序號往前不超過 256 包 → 接續：沿用舊的下一包序號、暫存包、已判定紀錄和統計。',
      '任一條不符，或沒有舊紀錄 → 用註冊時給的起始序號。',
    ],
    src: [src('src/audio-packet-receiver.ts', 730, 775), src('src/mic-runtime.ts', 237, 300)],
    clause: '5.1',
  },
  A7: {
    short: '排順序', kind: '選擇', tier: 'main', q: '這包排在哪？',
    exits: [
      { id: 'skip', line: true, when: '正是下一包', then: '交出', effect: 'on', to: 'A9', wire: 'seg:A7', packet: '直接往下', later: '暫存裡接得上的包一起交出' },
      { id: 'main', when: '前面有缺', then: '暫存', effect: 'hold', to: 'A8', wire: 'A7:main', why: '序號比下一包應有的大，但不超過 256 包', packet: '留在暫存，等缺的那包', later: '缺的那號登記缺號，符合條件可請補送' },
      { id: 'e0', when: '已在暫存或已經過去', then: '不用', effect: 'drop', to: null, why: '暫存已有同一號或交出過（重複）；判過遺失或無效（遲到）；其他（重播）', timeline: '已經判定的位置不會被晚到的包補上' },
      { id: 'e1', when: '往前跳太遠', then: '先當候選', effect: 'hold', to: null, why: '比下一包應有的序號多超過 256 包', packet: '先不交出', later: '下一包連號、位置不早於候選的結尾（中間可以有洞）→ 視為重新開始，清掉暫存，交出兩包；沒接上時，合格的新包改當候選' },
    ],
    lead: '主機只看序號，不看誰先到。「暫存」是已經收到、但前面還缺一包所以不能交出的包。只有正好是下一包的能直接往下走。',
    rules: [
      '先查：同一號已在暫存裡 → 記「重複」，不用。這一步在接續舊接收器之後，暫存可能是舊接收器留下的。',
      '算這包和「下一包應有的序號」差多少。差 0 → 交出，並把後面已暫存、接得上的包一起交出。',
      '落在後面（已經過去）→ 不用：交出過記「重複」，判定過遺失或無效記「遲到」，其他記「重播」。',
      '往前 256 包以內 → 暫存，進入等缺包。',
      '往前超過 256 包 → 先當候選；下一包剛好是它的下一號、位置不早於它的結尾（允許有洞、不能重疊），才確認重新開始：清掉暫存和補送紀錄，交出這兩包。沒接上時，合格的新包改當候選。跳超過 256×32 包或位置比已交出的早 → 不理。',
    ],
    src: [src('src/audio-packet-receiver.ts', 384, 435), src('src/audio-packet-receiver.ts', 777, 816)],
    clause: '5.2、5.3、5.4',
  },
  A8: {
    short: '等缺包', kind: '選擇', tier: 'main', q: '缺的那包現在怎麼處理？',
    exits: [
      { id: 'main', when: '缺的到了', then: '放行暫存', effect: 'on', to: 'A9', wire: 'A8:up', why: '缺的那號在判遺失前到了（直接來，或補送回來）', packet: '缺的那包自己在 A7 直接交出', later: '暫存裡接得上的包依序回到主線，一樣要過 A9' },
      { id: 'e0', when: '檢查時還沒到期', then: '繼續等', effect: 'hold', to: null, why: '計時器或新包進暫存時檢查，最早暫存那包等得還不夠久', packet: '暫存的包繼續留著' },
      { id: 'e1', when: '到期或超出視窗', then: '判遺失', effect: 'drop', to: 'A9', wire: 'A8:up', why: '最早暫存那包已等滿期限，或暫存超出視窗（8 包；可多等時 72 包）', packet: '缺的那號判為遺失，之後再來也不用', later: '暫存裡接得上的包放行，走同一條回線', timeline: '缺口要等下一包寫進時間軸時，在 A12 才確定' },
      { id: 'side', when: '可請補送', then: '請手機補送', effect: 'side', to: 'A4', wire: 'A8:side', why: '缺號登記滿 20 ms、仍可請求、有額度', packet: '不影響暫存；請求送到手機，手機從 A4 留的副本拿' },
    ],
    lead: '期限不是時間一到就自動生效，要等主機檢查時才判遺失（下面第 3 條）。還沒判之前，缺的那包一到就直接交出，即使已經過了期限。',
    rules: [
      '期限：暫存裡最早到的那包已等多久。平常 40 ms；混音離要用到這段還剩超過 60 ms（剛好 60 不算）時，可以多等，取 40 ms 和 600 ms 的大者。',
      '可以多等，不需要手機能補送：不能補送的手機，包也可能只是晚到。',
      '視窗：最新那包和下一包應有的序號差超過 8 包（可以多等時 72 包）→ 把最早缺的判遺失，放行接得上的包，直到回到視窗內。',
      '補送：缺號登記滿 20 ms 後（可能只是順序亂了），還要仍可請求（手機回報過有保留舊包、有收音世代、最近 500 ms 內有一條路通）和有額度（每秒補 25 個），才排入請求；沒有通的路就留到下一輪才送。重試有次數上限，並留兩成額度給新的缺口。',
    ],
    src: [src('src/audio-packet-receiver.ts', 437, 452), src('src/audio-packet-receiver.ts', 616, 632), src('src/audio-packet-receiver.ts', 828, 838), src('src/mic-runtime.ts', 372, 414), src('src/audio-packet-receiver.ts', 635, 727)],
    clause: '5.5、5.6、5.7、5.9',
  },
  A9: {
    short: '交出前', kind: '關卡', tier: 'guard', q: '樣本位置倒退了嗎？',
    close: '收包這段走完：每一包不是照序號交出，就是被判定不用或遺失；後面的包不會無限等前面那一包。',
    exits: [
      { id: 'main', line: true, when: '沒有', then: '交出', effect: 'on', to: 'A10', wire: 'seg:A9', packet: '交出解碼，寫進時間軸' },
      { id: 'e0', when: '倒退', then: '這包不用', effect: 'drop', to: null, why: '開頭早於上一個交出的包的結尾', packet: '記「位置無效」，序號照走', later: '下一號照常判斷', timeline: '會不會留洞，看下一包在 A12 落在哪' },
    ],
    lead: '「樣本位置」是這包聲音從這段收音的第幾個樣本開始。序號對了還不夠，開頭不能早於上一包的結尾；重疊的包整包不用，不拿它去蓋已交出的聲音。',
    rules: [
      '這包的開頭位置比上一個交出的包的結尾還早 → 判為無效，不交出，跳到下一號。',
      '否則交出解碼：PCM 直接用；Opus 走解碼器（預設關閉）。',
      '從等缺包放行的包，也要經過這一關。',
    ],
    src: [src('src/audio-packet-receiver.ts', 849, 878)],
    clause: '5.8',
  },
  A10: {
    short: '保護', kind: '關卡', tier: 'guard', q: '超前房間時鐘太多嗎？',
    exits: [
      { id: 'main', line: true, when: '沒有', then: '往下', effect: 'on', to: 'A11', wire: 'seg:A10' },
      { id: 'e0', when: '超前超過 60 秒', then: '不寫', effect: 'drop', to: null, why: '時間軸會伸到的位置超前房間時鐘超過 60 秒；記憶體保護，正常收音碰不到', packet: '不寫，每 10 秒記一次', timeline: '不變' },
    ],
    lead: '「房間時鐘」是主機安排所有聲音的共同時間。這一關只防記憶體被塞爆：時間軸寫得太遠、超前房間時鐘太多，就不再寫。',
    rules: [
      '比的是「時間軸已寫到的位置」和「這包的起點」取較遠者；這包屬於新的收音（世代或取樣率變了、或沒有位置）時，它會重新下錨，只看已寫到的位置。',
      '這個位置超前房間時鐘超過 60 秒 → 不寫。剛好 60 秒仍放行。',
    ],
    src: [src('src/audio-session.ts', 926, 934), src('src/audio-session.ts', 1614, 1629), src('src/mic-lead-guard.ts', 40, 58)],
    clause: '6.1',
  },
  A11: {
    short: '錨點', kind: '選擇', tier: 'main', q: '用哪個收音時鐘？',
    exits: [
      { id: 'main', line: true, when: '同一個', then: '照原錨點放', effect: 'on', to: 'A12', wire: 'seg:A11', packet: '原錨點加上這包自己的位置' },
      { id: 'e0', when: '第一包，或世代／取樣率變了', then: '下新錨點', effect: 'on', to: 'A12', wire: 'seg:A11', packet: '落在「房間現在 − 這包的長度」（最低 0）', later: '同一段收音之後都照這個錨點放', timeline: '之前已有收音時鐘，才記「收音重新開始」；舊收音的樣本留在原處' },
      { id: 'e1', when: '沒有位置', then: '接在尾端', effect: 'on', to: 'A12', wire: 'seg:A11', why: '舊版手機的包不帶位置', timeline: '少一包時，後面會被往前拉；畫面會提示手機過時' },
    ],
    lead: '「錨點」是這段收音的第 0 個樣本對到房間時鐘的哪裡。主機只在新收音開始時下一次錨，之後每包照自己的位置放，所以少一包會留下剛好一包長的洞，後面的字不會被往前拉。',
    rules: [
      '時間軸還沒有收音時鐘（第一包），或收音世代不同，或同世代但取樣率變了 → 新的收音時鐘：這包放在「房間現在的樣本位置 − 這包換算後的名義長度」（最低 0）；錨點＝這個位置減去這包自己的收音位置，所以第一包的位置不是 0 時，錨點和這包的起點不同。之前已有收音時鐘，才記為「收音重新開始」。',
      '同一個時鐘 → 照原錨點加上這包的位置。',
      '封包沒有位置（舊版）→ 只能接在尾端。',
    ],
    src: [src('src/pcm-ingest.ts', 73, 145)],
    clause: '6.2',
  },
  A12: {
    short: '寫入', kind: '選擇', tier: 'main', q: '這段落在時間軸哪裡？',
    exits: [
      { id: 'main', line: true, when: '接在後面', then: '寫入', effect: 'on', to: 'A13', wire: 'seg:A12' },
      { id: 'e0', when: '比結尾晚', then: '留缺口，照位置寫', effect: 'hole', to: 'A13', wire: 'seg:A12', packet: '照自己的位置寫入', timeline: '中間記成缺口，交給 A13 洞口補音' },
      { id: 'e1', when: '部分重疊', then: '只寫新的尾端', effect: 'on', to: 'A13', wire: 'seg:A12', packet: '重疊的開頭裁掉' },
      { id: 'e2', when: '全部重疊', then: '不寫', effect: 'drop', to: null, packet: '整段都已寫過' },
    ],
    lead: '時間軸只往後長。這裡才真正決定有沒有洞：新的一段的開頭和已寫結尾之間的距離，就是缺口。',
    rules: [
      '全部落在已寫的範圍內 → 不寫。',
      '部分重疊 → 只留新的尾端。',
      '開頭比已寫的結尾晚 → 中間記成缺口樣本數，照位置寫入。',
    ],
    src: [src('src/pcm-ingest.ts', 205, 226)],
    clause: '6.4',
  },
  A13: {
    short: '洞口補音', kind: '選擇', tier: 'main', q: '這個洞要補嗎？',
    close: '寫入這段走完：每段聲音照它在收音裡的位置放；缺的地方留成洞，能補就補，但紀錄上永遠是缺口。',
    exits: [
      { id: 'main', line: true, when: '沒有洞', then: '往下', effect: 'on', to: 'A14', wire: 'seg:A13' },
      { id: 'e0', when: '同一段收音、來得及', then: '合成延續', effect: 'on', to: 'A14', wire: 'seg:A13', why: '前後兩段都有位置、混音還沒播到洞口前 8 ms、洞前有足夠的同段收音、找得到音高或可延續的雜音', packet: '依洞前的聲音合成：有音高的部分重複週期，沒音高的延續雜音；前 10 ms 全量，之後淡出，最多 60 ms', timeline: '補的段落標「已補」；測量、錄音品質、可播性看到的仍是缺口' },
      { id: 'e1', when: '來不及或條件不夠', then: '只收平接縫', effect: 'hole', to: 'A14', wire: 'seg:A13', why: '混音已播到洞口前 8 ms 內，或換了收音、沒有位置、洞前歷史不夠、找不到音高也沒有雜音可延續', timeline: '洞維持靜音，前後接縫淡接，避免喀一聲' },
    ],
    lead: '洞後那一段寫進時間軸的那一刻，主機回頭看這個洞：用洞前剛唱的聲音，接一小段聽起來像延續的聲音。改的只有聽到的聲音，紀錄不變。',
    rules: [
      '只處理同一段收音裡、有位置的洞；收音重新開始的邊界不補，交給輸出端收邊。',
      '混音已經讀到洞口前 8 ms 以內 → 不補：補音要改寫洞前最後幾 ms 才接得順，已經播出去的改不了。',
      '洞前要有足夠的同段收音（不跨過收音重啟或更早的洞）才能學週期。',
      '找音高（60–500 Hz）：有音高 → 重複最近的週期，最多輪流用三個真實週期；沒音高 → 延續雜音；兩者依清晰度混合。都沒有 → 不補。',
      '前 10 ms 全量，之後線性淡出，最多 60 ms；洞更長時其餘留白，洞後那段從靜音淡入。前後接縫都做淡接。',
      '補出來的樣本進混音，但紀錄上仍是缺口：錄音品質、可播性、測量都看到原本的遺失。',
    ],
    src: [src('src/mic-track.ts', 236, 252), src('src/mic-track.ts', 865, 905), src('src/packet-loss-concealment.ts', 271, 407)],
    clause: '6.6',
  },
  A14: {
    short: '讀取頭', kind: '選擇', tier: 'main', q: '這一格要讀的聲音到了嗎？',
    exits: [
      { id: 'main', line: true, when: '到了', then: '照提前量讀', effect: 'on', to: 'A15', wire: 'seg:A14', packet: '讀「混音位置＋提前量」那一段' },
      { id: 'e0', when: '剛讀過頭', then: '先觀察 200 ms', effect: 'hold', to: 'A15', wire: 'seg:A14', why: '本來一直讀得到，這格突然讀過頭，而且不是讀取點自己往前移造成的', packet: '觀察期間不修正，這格可能讀到空白', later: '通常是手機無線電停一下，很快一次補齊' },
      { id: 'e1', when: '持續讀過頭', then: '往回拉', effect: 'on', to: 'A15', wire: 'seg:A14', why: '觀察後仍超出、聲音還在進來、手機沒有大量積壓', packet: '讀取點退到「剛好讀得到＋200 ms 餘裕」；慢慢耗盡時先退到讀得到，其餘每格再退 0.2 ms', later: '餘裕回到 200 ms 以上就還回去：滿 20 ms 一次還，否則每格還 0.2 ms' },
      { id: 'e2', when: '來源停了或手機積壓', then: '不追加拉回', effect: 'hold', to: 'A15', wire: 'seg:A14', why: '200 ms 內沒有新聲音進來，或手機回報「收了還沒送到」≥400 ms', packet: '照目前位置讀，讀到空白就是空白', later: '積壓期間修正退回積壓前的值；降到 200 ms 以下才結束' },
      { id: 'e3', when: '沒在預期人聲或無聲可讀', then: '修正歸零', effect: 'on', to: 'A15', wire: 'seg:A14', why: '混音沒在預期人聲，或保留的聲音都比讀取窗早', packet: '照實讀空白：這是真的斷，不是晚到' },
    ],
    lead: '人聲讀在「混音位置＋提前量」，提前量就是測量出來的人聲延遲。每一格讀之前先問：要讀的那段到了沒？沒到就要決定是等一下、往回拉，還是照實讀空白。',
    rules: [
      '提前量（線上標籤 c）：有測量值用測量值，沒有用估計值；減歌手微調；最多提前 400 ms（600 − 200 安全量）、最多往回 2800 ms；再減去前緣修正。',
      '超出量＝這格要讀到的位置，超過已到聲音的盡頭多少（含限幅器往前看的 3 ms）。',
      '為什麼不每格都對齊到盡頭：聲音一包一包到，逐格對齊會讓讀取頭在包與包之間重複同一段。',
      '折入：手機確認真的沒收到的時間 ≥250 ms、修正只剩 1 秒內就頂到保留上限 → 時間軸往後挪、修正同步減少，讀到的位置不變；遺失回報又變小 → 取消折入（7.3）。',
      '讀取頭怎麼移到新的提前量：漂移確認和估計值小修正以每格 0.2% 慢慢走；其他直接設。這格移動超過上限就是「跳」：兩邊都低於 −40 dB 馬上跳；否則最多等 3 秒：等滿 1 秒後，遇到不比等待中最安靜時大聲超過 1 dB、而且本身夠小聲（低於 −30 dB）或比等待中最大聲低 6 dB 以上的一刻就跳（小聲的平穩長音因此滿 1 秒就可能跳）；大聲長音一直沒有低 6 dB 的低谷，就等到 3 秒；不能再等時當下就跳。兩段都是真聲音用 5 ms 交叉淡化，否則 2 ms 收斂（7.4）。',
    ],
    src: [src('src/mic-track.ts', 495, 543), src('src/mic-frontier-correction.ts', 318, 436), src('src/mic-frontier-correction.ts', 459, 509), src('src/mic-read-head.ts', 209, 256)],
    clause: '7.1、7.2、7.3、7.4',
  },
  A15: {
    short: '人聲輸出', kind: '選擇', tier: 'main', q: '這一格接得上嗎？',
    close: '讀出這段走完：每 20 ms 讀在「混音位置＋提前量」；讀不到就觀察、往回拉或照實讀空白，所有邊緣都用 2 ms 接平，再和伴奏會合。',
    exits: [
      { id: 'main', line: true, when: '接得上', then: '照常輸出', effect: 'on', to: 'C1', wire: 'seg:A15', packet: '送去和伴奏會合' },
      { id: 'e0', when: '沒有可用樣本', then: '2 ms 淡到 0', effect: 'on', to: 'C1', wire: 'seg:A15', why: '未補的洞、讀到盡頭、時間軸開始之前', packet: '從上一個輸出值 2 ms 淡到 0，之後是 0' },
      { id: 'e1', when: '恢復有聲', then: '2 ms 淡回', effect: 'on', to: 'C1', wire: 'seg:A15', why: '前一刻沒有聲音，這一刻有了', packet: '從實際輸出值淡回', later: '從全靜音恢復時，限幅器用接下來那段重新設定，避免一開始就爆' },
      { id: 'e2', when: '換了收音', then: '先收斂再淡入', effect: 'on', to: 'C1', wire: 'seg:A15', why: '讀到新的收音世代', packet: '舊的從上一個輸出值收斂，新收音從 0 淡入', later: '限幅器改用新收音的第一段重新設定' },
    ],
    lead: '聲音從有到無、從無到有、換一段收音，都是一個邊緣；直接切會喀一聲。輸出前最後一關只管這些邊緣，用 2 ms 的漸變把它們接平。',
    rules: [
      '處理順序（線上標籤 ④）：增益（變動時逐樣本漸變）→ 壓縮器（預設關閉）→ 往前看 3 ms 的限幅器（一直開著，上限 −1 dBFS）→ 邊緣處理。',
      '沒有可用樣本：洞沒補到、讀到盡頭、時間軸開始之前 → 從上一個輸出值 2 ms 淡到 0。',
      '恢復有聲 → 從實際輸出值 2 ms 淡回；從全靜音恢復時，限幅器先用接下來那段設定。',
      '收音換了 → 先從上一個輸出值收斂，再讓新收音從 0 淡入；限幅器用新收音的第一段重新設定。',
      '補音補出來的樣本照常輸出，但仍記為來源缺失；時間軸開始前的負位置靜音不算缺失。',
    ],
    src: [src('src/mic-track.ts', 805, 856), src('src/source-output-edge.ts', 82, 204), src('src/mic-limiter.ts', 50, 106)],
    clause: '8.2',
  },

  // ── 測量線：人聲比伴奏晚多少（第十一段）──────────────
  D1: {
    short: '要不要提示音', kind: '關卡', tier: 'main', q: '這個收音組合還需要放提示音嗎？',
    exits: [
      { id: 'main', line: true, when: '需要', then: '準備放', effect: 'on', to: 'D2', wire: 'seg:D1', why: 'Robot 路線、提示音開著（預設開）、混音在跑、這個收音組合還沒量完、這一側還有次數', result: '還沒有手機那一側 → 先量手機；有了 → 量 Robot' },
      { id: 'skip', when: '不用或量不了', then: '交給歌曲比對', effect: 'side', to: 'D6', jump: true, why: '不是 Robot 路線或關掉；已有不過時的結果；這個收音組合已量完；三次失敗已放棄' },
      { id: 'e0', when: '錄音或收集中', then: '這次不放', effect: 'hold', to: null, why: '正在錄音、合唱測試、或歌曲比對正在收集', later: '錄音中還沒有任何測量值時，改由歌曲比對代替提示音（11.5）' },
      { id: 'e1', when: '上一次還沒完', then: '等', effect: 'hold', to: null, why: '上一次還在等回覆或分析；或剛失敗不到 100 ms', later: '下一次計時再問' },
    ],
    lead: 'Robot 伴奏路線上，最快的量法是放提示音：手機那側和 Robot 那側各放一次，聽它們各自晚多少，再相減。主機每次計時都先做這個判斷。',
    rules: [
      '判斷順序：路線與開關 → 錄音／合唱測試／收集中 → 手機那側屬於舊收音就丟掉 → 已有結果 → 上一次未完 → 已放棄 → 已量完 → 選哪一側 → 次數與 100 ms 間隔 → 路徑就緒（D2）。',
      '每一側最多 3 次；手機那側量到後先存著，下一次量 Robot。',
      '手動「重量」會讓已有的結果不再擋住。',
      '「收音組合」＝ 混音代數、人聲收音世代、伴奏收音世代、兩邊取樣率、來源代數；任一變了，舊結果就不算數。',
    ],
    src: [src('src/boot-probe-coordinator.ts', 241, 280), src('src/probe-lifecycle.ts', 173, 179), src('src/server.ts', 842, 848)],
    clause: '11.1、11.5',
  },
  D2: {
    short: '路徑就緒', kind: '選擇', tier: 'main', q: '兩邊的路準備好了嗎？',
    exits: [
      { id: 'main', line: true, when: '好了', then: '放', effect: 'on', to: 'D3', wire: 'seg:D2', result: '手機在 200 ms 後放三個音（0、125、330 ms）；Robot 那側放同樣的提示音' },
      { id: 'e0', when: '路沒通', then: '不放', effect: 'hold', to: null, why: '手機：控制連線不在、人聲沒在流或不可播。Robot：伴奏沒連、不可播、或 Robot 播放頁沒連著' },
      { id: 'e1', when: '手機送的全是 0', then: '最多等 15 秒', effect: 'hold', to: 'D3', wire: 'seg:D2', why: '麥克風還沒真的開聲', later: '15 秒後照放' },
      { id: 'e2', when: '歌手正在唱', then: '最多等 6 秒', effect: 'hold', to: 'D3', wire: 'seg:D2', why: '沒在播歌時，最近 0.4 秒不夠安靜：要 ≤−55 dBFS，或 ≤−40 dBFS 而且不比最近 4 秒最安靜時大 4 dB 以上', later: '等到停頓，或 6 秒後照放' },
      { id: 'e3', when: '手機頁面時鐘還沒到', then: '最多等 4 秒', effect: 'hold', to: 'D3', wire: 'seg:D2', why: '歌手也是放歌的人，主機還沒有這個頁面的時鐘', later: '每段收音最多等 4 秒，之後照放' },
    ],
    lead: '提示音只放一次就要聽清楚，所以先確認兩邊的路都通，並盡量挑個好時機：麥克風真的有聲、歌手沒在唱。等待都有上限，時間到就照放。',
    rules: [
      'Robot 路線時，伴奏必須是 Robot，而且 Robot 播放頁連著。',
      '三種等待（全 0、等停頓、等頁面時鐘）都只等一段時間，時間到就照放，不會卡住測量。',
    ],
    src: [src('src/boot-probe-coordinator.ts', 187, 190), src('src/boot-probe-coordinator.ts', 292, 300), src('src/probe-silence-hold.ts', 1, 32), src('src/probe-voice-hold.ts', 12, 60)],
    clause: '11.2',
  },
  D3: {
    short: '放出與收齊', kind: '選擇', tier: 'main', q: '這次放的聲音收齊了嗎？',
    exits: [
      { id: 'main', line: true, when: '收齊', then: '分析', effect: 'on', to: 'D4', wire: 'seg:D3' },
      { id: 'e0', when: '還沒收齊', then: '等', effect: 'hold', to: null, later: '每次計時再看' },
      { id: 'e1', when: '沒回覆或播放失敗', then: '失敗一次', effect: 'drop', to: 'D1', why: '3 秒沒收到手機回覆；手機回報失敗（音訊環境被換掉、沒在跑、喚醒超過 1 秒）', later: '算一次失敗，100 ms 後可再放' },
      { id: 'e2', when: '超過 8 秒', then: '逾時', effect: 'drop', to: 'D1', why: '逾時先於「收齊了沒」檢查：超過 8 秒（剛好 8 秒還不算）就判逾時，就算已經收齊' },
      { id: 'e3', when: '混音重開或收音換了', then: '放棄這一輪', effect: 'drop', to: 'D1' },
    ],
    lead: '提示音放出去之後，要等它從手機喇叭、經過麥克風、一路傳回主機。主機每次計時看一次：收齊了才分析。',
    rules: [
      '判斷順序：混音重開或收音換了 → 逾時（8 秒）→ 還沒收齊。',
      '手機那側：已不是同一段收音、或請求已被取代 → 不出聲也不回覆；頁面被暫停 → 剩下的音取消；回覆送不出 → 把音停掉。',
    ],
    src: [src('src/boot-probe-coordinator.ts', 335, 374), src('src/boot-probe-analysis-readiness-policy.ts', 27, 37), src('public/calibration-probe-playback.js', 1, 80)],
    clause: '11.3、11.4',
  },
  D4: {
    short: '證據可用', kind: '選擇', tier: 'main', q: '這一側聽得出晚多少嗎？',
    exits: [
      { id: 'main', line: true, when: '聽得出', then: '留下這一側', effect: 'on', to: 'D5', wire: 'seg:D4', why: '相關 ≥0.5、延遲合理（手機 80–800 ms、Robot 0–500 ms）、手機的三個音都有起音', result: '手機那側存起來，下次量 Robot；Robot 那側 → 和手機那側結合' },
      { id: 'e0', when: '手機弱，但兩次一致', then: '用較強那次', effect: 'on', to: 'D5', wire: 'seg:D4', why: '相關 <0.5 但三個音都起音；這一輪另有一次落在同一處（兩次都 ≥0.25、都在 80–400 ms、相差 ≤50 ms）' },
      { id: 'e1', when: '手機弱，但累積夠', then: '用那個位置', effect: 'on', to: 'D5', wire: 'seg:D4', why: '這一輪各次合起來，三個音落在同一處的程度超過門檻（歌聲底下也聽得出）' },
      { id: 'e2', when: '聽不出', then: '失敗一次', effect: 'drop', to: 'D1', why: '範圍內有沒到的聲音、缺口 >300 ms（手機有例外，見下）、相關太低、延遲不合理、音沒起音', later: '每一側最多 3 次；第三次失敗 → 放棄提示音，交給歌曲比對，並沿用已收的證據' },
    ],
    lead: '主機把收到的聲音和提示音比對，找最像的位置，就是這一側晚了多少。手機那側常被歌聲蓋住，所以有兩條補救。',
    rules: [
      '缺口 >300 ms 也算失敗；手機例外：三個音完整、相關 ≥0.7、延遲 80–800 ms，而且每個音都起音。',
      '起音強度 <1.2 算沒起音。',
    ],
    src: [src('src/boot-probe-coordinator.ts', 419, 560), src('src/probe-match-plausibility.ts', 1, 80), src('src/probe-under-voice.ts', 1, 60)],
    clause: '11.4',
  },
  D5: {
    short: '兩側結合', kind: '關卡', tier: 'main', q: '手機那一側還屬於這段收音嗎？',
    close: '提示音這段走完：得到一個測量值＝手機延遲 − Robot 延遲 ＋ 播放器偏差，直接送去 D10。不論量到與否，之後只要歌在播、伴奏和手機都連著、聲音在流，就由歌曲比對接著量，比對確認的值可以取代它。',
    exits: [
      { id: 'main', line: true, when: '是', then: '算出測量值', effect: 'on', to: 'D10', wire: 'D5:out', result: '提前量 ＝ 手機延遲 − Robot 延遲 ＋ Robot 播放器偏差（依速度換算）；信心取兩側較弱的那個' },
      { id: 'e0', when: '不是', then: '不結合', effect: 'drop', to: 'D1', why: '混音代數、人聲收音世代或取樣率和量手機時不同', later: 'Robot 那一側留著（下一位拿麥克風的人也能用），手機那側重量' },
    ],
    lead: '手機那側量的是「手機喇叭 → 麥克風 → 主機」，Robot 那側量的是「Robot → 主機」。兩者相減，再補上 Robot 播放器比歌曲時間快慢多少，就是人聲該提前多少。',
    rules: [
      '這個值成為「提示音來源」的測量值，交給 D10 判斷能不能控制混音。',
      '房間沒在播歌時，套用時不加播放器偏差（D11）。',
    ],
    src: [src('src/boot-probe-coordinator.ts', 569, 609), src('src/boot-calibration.ts', 100, 113)],
    clause: '11.4',
  },
  D6: {
    short: '比對條件', kind: '選擇', tier: 'main', q: '可以開始比對歌曲嗎？',
    exits: [
      { id: 'main', line: true, when: '條件都齊', then: '開始收集', effect: 'on', to: 'D7', wire: 'seg:D6', result: '人聲和伴奏各收 6 秒；提示音是用完次數結束的 → 沿用它收集的證據' },
      { id: 'e0', when: '提示音還沒結束', then: '等', effect: 'hold', to: null, why: '提示音還在量：沒成功、也還沒用完次數（錄音中由歌曲比對代替時不在此限）', later: '提示音結束後，下一次計時再問' },
      { id: 'e1', when: '已有確認的比對值', then: '交給持續驗證', effect: 'side', to: 'D9', jump: true, why: '不是 Robot 路線而有確認值；或 Robot 路線上已經是歌曲比對值（提示音的值可以被取代）' },
      { id: 'e2', when: '連線或播放不齊', then: '等', effect: 'hold', to: null, why: '歌曲對應沒就緒、混音沒在跑、伴奏或麥克風沒連、任一邊不可播、手機的歌沒在播' },
      { id: 'e3', when: '距上次不到 15 秒', then: '等', effect: 'hold', to: null, why: '自動開始之間至少隔 15 秒，失敗後不會馬上重來', later: '時間到、其他條件也齊就開始' },
    ],
    lead: '提示音結束後（成功或用完次數），改用唱歌本身來量：把人聲和伴奏放在一起比，找出人聲晚了多少。不是 Robot 路線時，這是唯一的量法。',
    rules: [
      '判斷順序：自動比對開關 → 提示音結束了沒 → 歌曲對應 → 混音在跑、沒在收集 → 提示音正等偏差重新套用 → 已有確認值 → 15 秒間隔 → 連線與播放。',
      '手動開始另有一組條件：錄音中不能重做提示音；提示音進行中不能；兩邊要連著、在流；手機要在播歌。',
    ],
    src: [src('src/content-calibration-coordinator.ts', 167, 198), src('src/auto-content-calibration-policy.ts', 1, 60)],
    clause: '11.6',
  },
  D7: {
    short: '這窗可信', kind: '關卡', tier: 'main', q: '這一窗的比對可信嗎？',
    exits: [
      { id: 'main', line: true, when: '全部通過', then: '算延遲', effect: 'on', to: 'D8', wire: 'seg:D7', result: '全窗最佳延遲算兩票、每個支持的小段各一票，取中位數；可接受 ±2500 ms' },
      { id: 'e0', when: '收不齊', then: '失敗', effect: 'drop', to: 'D6', why: '任一邊 1.5 秒不可播；或 20 秒收不齊' },
      { id: 'e1', when: '聽不清楚', then: '失敗', effect: 'drop', to: 'D6', why: '缺口 >300 ms、伴奏低於 −50 dBFS、有活動的頻帶少於 3 個', mix: '撤回暫用值；確認值照留' },
      { id: 'e2', when: '答案不唯一', then: '失敗', effect: 'drop', to: 'D6', why: '最佳相關 <0.18；距最佳 100 ms 外另有峰值只差 <0.05；支持的頻帶 <3；支持的小段 <3；小段之間差 >140 ms', mix: '撤回暫用值；確認值照留' },
      { id: 'e3', when: '收音組合變了', then: '失敗', effect: 'drop', to: 'D6', why: '分析期間換了收音或混音重開；分析 20 秒沒結果也算失敗' },
    ],
    lead: '歌曲比對容易誤判：伴奏太小聲、頻帶太窄，或兩個位置都很像，都可能得出錯的答案。所以每一窗先過九道關，任一不過就整窗不用。',
    rules: [
      '九道關依序：缺口 >300 ms；伴奏 <−50 dBFS；活動頻帶 <3；最佳相關 <0.18；另有相近答案（差 <0.05）；在最佳位置得分 ≥0.12 的頻帶 <3；可驗證的小段 <3；得分 ≥0.04 且在最佳 100 ms 內的小段 <3；這些小段的延遲相差 >140 ms。',
      '失敗後回到 D6：自動比對距上次開始 15 秒後才會再開始。',
    ],
    src: [src('src/timing-calibration.ts', 265, 424), src('src/calibration-session.ts', 694, 741), src('src/calibration-session.ts', 829, 839)],
    clause: '11.7',
  },
  D8: {
    short: '採用程度', kind: '選擇', tier: 'main', q: '這個結果能採用到什麼程度？',
    exits: [
      { id: 'main', line: true, when: '最近 3 窗差 ≤25 ms', then: '確認', effect: 'on', to: 'D10', wire: 'D8:out', result: '成為「歌曲比對來源」的確認值', later: '成為驗證基準，之後每 30 秒驗一次（D9）' },
      { id: 'e0', when: '信心 ≥0.55、還沒有確認值', then: '先暫用', effect: 'on', to: 'D10', wire: 'D8:out', mix: '先控制混音；之前確認的值不會被暫用值蓋掉', later: '繼續比對下一窗' },
      { id: 'e1', when: '都不是', then: '繼續比對', effect: 'hold', to: 'D7' },
    ],
    lead: '一窗通過還不夠：要連續三窗都落在 25 ms 內才確認。在那之前，夠有信心的結果可以先暫用，讓混音不必空等。',
    rules: [
      '暫用值只在沒有確認值（或目前用的也是暫用值）時才上。',
      '之後某一窗失敗 → 撤回暫用值；只有先前有確認值才有舊值可回復。',
    ],
    src: [src('src/calibration-session.ts', 778, 827)],
    clause: '11.7',
  },
  D9: {
    short: '持續驗證', kind: '選擇', tier: 'main', q: '這個值還準嗎？',
    close: '歌曲比對這段走完：連三窗一致才確認；確認之後每 30 秒再驗一次，連兩窗同方向才改值。',
    exits: [
      { id: 'main', line: true, when: '差 ≤30 ms', then: '穩定', effect: 'on', to: null, later: '30 秒後再驗' },
      { id: 'e0', when: '第一次超過', then: '存疑，馬上再收一窗', effect: 'hold', to: null, why: '和確認值差超過 30 ms', later: '不等 30 秒：連線與播放條件一齊，就收一個新的、不重疊的 6 秒窗' },
      { id: 'e1', when: '第二窗同方向、差 ≤25 ms', then: '確認漂移', effect: 'on', to: 'D10', wire: 'seg:D9', why: '兩窗都往同一邊偏，而且彼此差 ≤25 ms', mix: '改用新值，提出「慢慢走」；實際走或跳由讀取頭決定（7.4）' },
      { id: 'e2', when: '兩窗不一致', then: '維持原值', effect: 'hold', to: null, later: '30 秒後重來；第二窗不會當成新的存疑' },
      { id: 'e3', when: '收音組合變了', then: '停止驗證', effect: 'drop', to: null, why: '量確認值時的收音組合，和這一窗或現在的不同', mix: '驗證基準清掉；要重新比對才有新的基準' },
    ],
    lead: '確認之後，手機的延遲仍可能慢慢改變。用確認過的歌曲比對值時，每 30 秒再收一窗對照；要連兩窗同方向才相信它真的變了。',
    rules: [
      '驗證中斷或無效 → 10 秒後再試。歌暫停 → 取消進行中的驗證。',
      '條件同 D6 的連線與播放。',
    ],
    src: [src('src/content-calibration-validator.ts', 223, 236), src('src/content-calibration-validator.ts', 352, 419)],
    clause: '11.8',
  },
  D10: {
    short: '能否控制混音', kind: '選擇', tier: 'main', q: '這份測量現在能控制混音嗎？',
    exits: [
      { id: 'main', line: true, when: '能', then: '套用', effect: 'on', to: 'D11', wire: 'seg:D10' },
      { id: 'e0', when: '暫時缺偏差或歌曲對應', then: '暫留', effect: 'hold', to: null, why: '以前有過偏差，只是現在暫時缺了：用提示音值、房間有歌，但播放器偏差不新鮮；或用歌曲比對值，但歌曲對應沒就緒', mix: '維持目前的值，不停聲、也不換成估計值' },
      { id: 'e1', when: '不能', then: '撤銷', effect: 'drop', to: 'D12', jump: true, why: '沒有值或屬於舊收音組合；提示音還沒結束而這個值不是提示音的（重新測量期間保留的確認值除外）；Robot 播放頁沒連著；缺偏差而且從沒有過', mix: '先看提示音的值能不能重新接手；不能就由估計值（D12）控制' },
    ],
    lead: '換歌、換人或重開收音之後，原來的測量值可能不準，所以每次計時都先確認它還能不能用。',
    rules: [
      '判斷順序：沒有值或舊組合 → 提示音進行中而值不是提示音的（重新測量期間保留的確認值例外）→ Robot 播放頁 → 缺播放器偏差（只在提示音值、房間有歌時要求）→ 缺歌曲對應（只在歌曲比對值時要求）→ 套用。',
      '「暫留」是為了短暫斷線不讓聲音亂跳。',
    ],
    src: [src('src/calibration-applicability.ts', 1, 80)],
    clause: '11.9',
  },
  D11: {
    short: '更新目標', kind: '選擇', tier: 'main', q: '混音的目標提前量要更新嗎？',
    close: '控制混音這段走完：仍然有效的值才控制混音；小差不追，新結果或差 ≥40 ms 才更新目標，交給讀取頭（A14）移過去。',
    exits: [
      { id: 'main', line: true, when: '新結果或差 ≥40 ms', then: '更新目標', effect: 'on', to: 'A14', wire: 'seg:D11', mix: '歌曲比對值直接設，讀取頭用「跳」過去（會等安靜）；確認的漂移提出慢慢走' },
      { id: 'e0', when: '同一個值、差 <40 ms', then: '不動', effect: 'hold', to: null, why: '避免追著小抖動跑' },
      { id: 'e1', when: '量時沒記下偏差', then: '清掉', effect: 'drop', to: null, why: '提示音值少了當時的播放器偏差：不讓來源不明的值控制混音' },
      { id: 'e2', when: '偏差和當時不同', then: '暫留等重套', effect: 'hold', to: null, later: '偏差穩定後用「路徑＋新偏差」重新套用' },
    ],
    lead: '能控制混音的值，還要決定要不要真的動讀取頭。小差不追，大差或新結果才更新；更新後由讀取頭（A14、7.4）決定怎麼移過去。',
    rules: [
      '房間沒在播歌 → 提示音值只用量到的路徑，不加播放器偏差。',
      '提示音值重新套用：目前用的是提示音值（或歌曲比對值剛被撤銷）、房間有歌、路徑已量、偏差新鮮、組合相同，而且有新結果或差 ≥40 ms。',
      '確認的歌曲比對值換算回路徑，和提示音路徑差 ≤100 ms → 記下，下一首歌開始就用，不必等重新比對。',
    ],
    src: [src('src/calibration-alignment.ts', 1, 120), src('src/boot-probe-reapplication.ts', 1, 60)],
    clause: '11.10',
  },
  D12: {
    short: '備援估算', kind: '選擇', tier: 'main', q: '沒有測量值時，估計值放在哪？',
    close: '估計值和測量並行：沒有可用的測量值時，由它決定提前量；小差慢慢走，差很遠要確認 1 秒才放。',
    exits: [
      { id: 'main', line: true, when: '這首歌第一個候選', then: '直接放', effect: 'on', to: 'A14', wire: 'seg:D12', mix: '讀取頭會等安靜再跳（7.4）' },
      { id: 'e0', when: '和目前差 ≤20 ms', then: '慢慢走', effect: 'on', to: 'A14', wire: 'seg:D12', why: '差在讀取頭一次能走的上限（20 ms）內', mix: '讀取頭每格以 0.2% 的速度走過去，聽不出來（7.4）' },
      { id: 'e1', when: '差很遠', then: '連續 1 秒同處才放', effect: 'hold', to: 'A14', wire: 'seg:D12', why: '候選要連續 1 秒都落在 20 ms 內；在那之前不動' },
      { id: 'e2', when: '候選接近目前的目標', then: '維持目標', effect: 'hold', to: null, why: '候選離目前目標的距離 ×2 ≤ 離實際聽到位置的距離：目標已經在路上（可能正等安靜才跳），不必重下' },
      { id: 'e3', when: '沒有候選', then: '停在目前聽到的位置', effect: 'hold', to: null, mix: '還在等安靜的跳撤回' },
    ],
    lead: '測量要時間，這段期間也要有個提前量。手機和 Robot 都會回報「這個樣本是歌的第幾秒」，兩者一比，就能估出人聲晚多少。它和測量並行，一直在算。',
    rules: [
      '候選（Robot 路線、歌在播時才算）：兩邊都要連續 3 次前後一致、同一首歌、同速度、1 秒內的新回報，而且那個樣本的聲音已經到了。',
      '聲音還沒到 → 這次不算，也不撤銷：進行中的慢慢走和確認進度都保留。',
      '算出超過 ±2000 ms → 不用。',
      '加上路徑差：這段收音學到的 → 這支麥克風過去 5 次的中位數 → 都沒有就不加。',
      '學路徑差：有確認的測量值、混音沒落後它 40 ms 以上、這首歌還沒學過；連續 3 秒變動 ≤50 ms、中位數 ≤400 ms → 學到。',
      '換麥克風主人或混音重開 → 全部重來。',
    ],
    src: [src('src/server.ts', 2105, 2185), src('src/sample-song-fallback.ts', 1, 120), src('src/fallback-path-offset.ts', 1, 60)],
    clause: '11.11',
  },

  // ── 伴奏線：Robot（第九段）──────────────────────
  B1: {
    short: 'Robot 播放器', kind: '關卡', tier: 'main', q: '這台 Robot 可以跟歌了嗎？',
    exits: [
      { id: 'main', line: true, when: '就緒', then: '跟上房間的歌', effect: 'on', to: 'B2', wire: 'seg:B1' },
      { id: 'e0', when: '已被較新的 Robot 取代', then: '暫停並靜音', effect: 'drop', to: null },
      { id: 'e1', when: '播放器或手機時間還沒到', then: '等', effect: 'hold', to: null, why: '播放器沒準備好，或還沒收到房間的歌曲時間' },
      { id: 'e2', when: '播放器出錯或卡住', then: '重新整理頁面', effect: 'side', to: null, why: '錯誤持續 5 秒、15 秒沒載入、手機在播而播放器 12 秒沒前進', later: '5 分鐘最多 3 次，用完只記錄；「這支影片不能播」不重整（重整也沒用），只回報主機' },
      { id: 'e3', when: '伴奏斷了持續 30 秒', then: '主機重啟 Robot', effect: 'side', to: null, why: '伴奏沒連上、沒在送、或 Robot 播放頁沒連上；而且是重啟能解決的故障', later: '上次重啟後 60 秒內不動；10 分鐘內最多 3 次，用完就放棄' },
    ],
    lead: '伴奏只考慮 Robot：一台機器上的瀏覽器播 YouTube，把播出的聲音錄下來送進主機。它要跟著歌手手機上的那首歌走。',
    rules: [
      '頁面看門狗每秒檢查一次，只在有手機時間時才動作。',
      '主機的自動重啟由系統排程：Robot 服務本來就沒開、沒有故障、或有重啟解決不了的故障（伴奏不是 Robot 路線）→ 都不動。',
    ],
    src: [src('public/source.js', 445, 470), src('public/robot-player-watchdog.js', 1, 145), src('src/robot-semantic-recovery-policy.ts', 1, 206)],
    clause: '9.5、9.6、9.7',
  },
  B2: {
    short: '跟上歌曲時間', kind: '選擇', tier: 'main', q: 'Robot 的歌要怎麼跟上房間的歌？',
    exits: [
      { id: 'main', line: true, when: '差得不多', then: '照播、回報偏差', effect: 'on', to: 'B3', wire: 'seg:B2', why: '房間和播放器都在播、已過換位後 1 秒、偏差是有效數字', result: '回報「播放器時間 − 目標時間」，主機拿它算播放器偏差（D5、D10 用）' },
      { id: 'e0', when: '影片不同', then: '載入到目標時間', effect: 'on', to: 'B3', wire: 'seg:B2', later: '1 秒內不回報偏差' },
      { id: 'e1', when: '速度不同', then: '改成房間速度', effect: 'on', to: 'B3', wire: 'seg:B2', why: '速度相差 >0.001', later: '改完繼續往下判斷', mix: '速度改變會撤銷歌曲對應：歌曲比對值失效，提示音值保留（牆上時間）' },
      { id: 'e2', when: '差 >0.45 秒', then: '換位', effect: 'on', to: 'B3', wire: 'seg:B2', why: '距上次換位已 1 秒，而且上次換位後回報過偏差、或房間和播放器不是都在播', later: '房間在播 → 回報「跟隨修正」：有確認的比對證據就保留歌曲對應並驗證，否則撤銷（E11）' },
    ],
    lead: '主機約每 250 ms 把房間的歌曲時間發給 Robot。Robot 每收到一次就比一次：同一支影片、同速度、位置差不多，就照播；差太多才動。',
    rules: [
      '判斷順序：影片 → 速度 → 換位 → 回報偏差；最後依房間狀態播放或暫停。都不符合 → 這次不換位也不回報。',
      '主機端：偏差 >5 秒 → 播放器跳走了，撤銷歌曲對應；>450 ms → 清掉偏差紀錄重新累積。',
      '偏差累積滿 3 秒、前後半的中位數差 ≤15 ms 才算穩定；2 秒內有回報才新鮮；用最近 2 秒的中位數。',
    ],
    src: [src('public/source.js', 445, 575), src('src/robot-player-offset.ts', 1, 159), src('src/server.ts', 3840, 3890)],
    clause: '9.5、9.8、9.9',
  },
  B3: {
    short: '錄下播出', kind: '關卡', tier: 'guard', q: '這是剛啟動時的舊聲音嗎？',
    exits: [
      { id: 'main', line: true, when: '不是', then: '組成一框', effect: 'on', to: 'B4', wire: 'seg:B3', result: '每 20 ms 一框，記下它在這段收音的樣本位置' },
      { id: 'e0', when: '剛啟動的前 250 ms', then: '丟掉、不計位置', effect: 'drop', to: null, why: '程式啟動前就累積在擷取管線裡的舊聲音；送出會讓整條伴奏時間軸卡在過去', timeline: '位置從之後的現場聲音開始算，主機照第一框到達的時刻下錨' },
    ],
    lead: '擷取一開始，管線裡可能塞著啟動前的聲音。這些不是現場，所以整段丟掉，而且不算位置。',
    rules: ['這和 B4 的「丟掉」不同：B4 丟掉的框位置照走，主機那邊是洞；這裡丟掉的根本不算進位置。'],
    src: [src('src/backing-stdin.ts', 289, 300), src('src/backing-pcm-framer.ts', 1, 84)],
    clause: '9.1',
  },
  B4: {
    short: '送出', kind: '選擇', tier: 'main', q: '這框送得出去嗎？',
    exits: [
      { id: 'main', line: true, when: '送得出去', then: '送出', effect: 'on', to: 'B5', wire: 'seg:B4', result: '距上次滿 250 ms 時，緊接著送一次歌曲時鐘：這框結束時對應的牆上時間' },
      { id: 'e0', when: '主機沒連上', then: '不送，位置照走', effect: 'hole', to: null, timeline: '主機上是洞，後面不往前擠' },
      { id: 'e1', when: '會超過 200 ms 佇列', then: '丟掉這框', effect: 'hole', to: null, why: '網路塞住：現有佇列加上這框會超過 200 ms', timeline: '位置照走，主機上是洞；記下丟了多少' },
    ],
    lead: '伴奏是即時的：送不出去的框寧可丟掉、留成洞，也不要排隊晚到，或讓後面的聲音往前擠。',
    rules: ['歌曲時鐘跟在框後面送，主機收到那個樣本才對得上；丟掉的框不送時鐘，由下一個送出的框補（仍要距上次滿 250 ms）。'],
    src: [src('src/backing-stdin.ts', 236, 288)],
    clause: '9.1',
  },
  B5: {
    short: '主機接受', kind: '關卡', tier: 'main', q: '這是目前獲准的 Robot 伴奏嗎？',
    exits: [
      { id: 'main', line: true, when: '是', then: '寫入', effect: 'on', to: 'B6', wire: 'seg:B5' },
      { id: 'e0', when: '不是目前的連線或混音沒在跑', then: '不收', effect: 'drop', to: null },
      { id: 'e1', when: '換了一段新收音', then: '伴奏時間軸重來', effect: 'on', to: 'B6', wire: 'seg:B5', why: '收音世代、取樣率變了，或位置倒退（重連時往前跳不算，伴奏端斷線時時鐘照走）', mix: '人聲時間軸不動；進行中的測量放棄' },
    ],
    lead: '主機只收一個伴奏來源。新的伴奏連線進來時，先確認身分和格式，再看它是不是同一段收音的延續。',
    rules: [
      '連線時：沒有基礎設施金鑰 → 拒絕；取樣率無效、收音世代和位置只給一個或值無效 → 錯誤。',
      '取代舊的伴奏連線 → 通知舊的。接受後開始預期伴奏；混音沒在跑就開始。',
    ],
    src: [src('src/server.ts', 4272, 4313), src('src/server.ts', 4421, 4450)],
    clause: '9.2、9.3',
  },
  B6: {
    short: '伴奏時間軸', kind: '選擇', tier: 'main', q: '這段落在伴奏時間軸哪裡？',
    exits: [
      { id: 'main', line: true, when: '接在後面', then: '寫入', effect: 'on', to: 'B7', wire: 'seg:B6' },
      { id: 'e0', when: '比結尾晚', then: '留洞，照位置寫', effect: 'hole', to: 'B7', wire: 'seg:B6', timeline: '洞兩邊的真實聲音做 2 ms 收邊，洞本身保持靜音；伴奏的洞不補' },
      { id: 'e1', when: '部分重疊', then: '只寫新的尾端', effect: 'on', to: 'B7', wire: 'seg:B6' },
      { id: 'e2', when: '全部重疊', then: '不寫', effect: 'drop', to: null },
    ],
    lead: '伴奏時間軸和人聲一樣，照每框記下的位置放：接得上就寫，缺了留洞，重疊的只留新的部分。',
    rules: [
      '錨點、重疊、洞的規則同人聲（A11、A12）；全零的合法聲音不算缺口。',
      '只有 Robot 路線才做 1 樣本的時鐘追蹤。',
      '收音世代變了 → 進行中的測量放棄。',
    ],
    src: [src('src/audio-session.ts', 937, 980)],
    clause: '9.3',
  },
  B7: {
    short: '伴奏讀取', kind: '選擇', tier: 'main', q: '這一格有可讀的伴奏嗎？',
    exits: [
      { id: 'main', line: true, when: '有', then: '照讀', effect: 'on', to: 'C1', wire: 'seg:B7', result: '讀混音位置本身的伴奏，乘上目前的歌曲增益' },
      { id: 'e0', when: '缺', then: '2 ms 淡出', effect: 'on', to: 'C1', wire: 'seg:B7' },
      { id: 'e1', when: '伴奏收音換了', then: '收斂後淡入', effect: 'on', to: 'C1', wire: 'seg:B7' },
    ],
    lead: '伴奏不提前讀：主機收到的就是房間該聽到的歌。人聲提前讀（A14），就是為了對回這裡。',
    rules: ['邊緣處理和人聲相同（A15）：缺 → 2 ms 淡出；換收音 → 先收斂再淡入。'],
    src: [src('src/audio-session.ts', 1295, 1305)],
    clause: '8.3',
  },
  // ── 會合與輸出（第八、十三、十四段）────────────────
  C0: {
    short: '混音時鐘', kind: '選擇', tier: 'main', q: '輪到出下一格了嗎？',
    exits: [
      { id: 'main', line: true, when: '輪到', then: '出一格', effect: 'on', to: 'C1', wire: 'seg:C0', result: '同時讀人聲（A14）和伴奏（B7）' },
      { id: 'e0', when: '開始還不到 600 ms', then: '不出', effect: 'hold', to: null, why: '預緩衝：整個房間聽到的都晚 600 ms，換來晚到的聲音還趕得上' },
      { id: 'e1', when: '落後了', then: '一次最多補 5 格', effect: 'on', to: 'C1', wire: 'seg:C0' },
    ],
    lead: '混音時鐘決定房間的「現在」。它從混音開始起算，晚 600 ms 才出第一格；之後每 20 ms 一格，同時向人聲和伴奏各要一格。',
    rules: [
      '計時器約每 5 ms 跑一次：應有格數 ＝（經過時間 − 600 ms）÷ 20 ms ＋ 1。',
      '混音在第一段人聲到達、或 Robot 伴奏註冊時開始（E1）。',
    ],
    src: [src('src/audio-session.ts', 1080, 1110), src('shared/live-buffer.js', 1, 15)],
    clause: '8.1',
  },
  C1: {
    short: '會合', kind: '選擇', tier: 'main', q: '現在由哪些來源一起輸出？',
    exits: [
      { id: 'main', line: true, when: '只有一個', then: '原音量', effect: 'on', to: 'C2', wire: 'seg:C1', mix: '150 ms 內回到原音量，不留加總空間' },
      { id: 'e0', when: '兩個都在', then: '伴奏降到 0.65', effect: 'on', to: 'C2', wire: 'seg:C1', why: '人聲和伴奏都「被預期」，或離開的那個還有沒放完的聲音', mix: '歌曲增益 150 ms 內降到 0.65；人聲上限＋歌曲增益 >1 時兩者一起縮小，比例不變' },
      { id: 'e1', when: '有來源加入', then: '10 ms 交叉淡化', effect: 'on', to: 'C2', wire: 'seg:C1', why: '等加入的那一方真的有聲音時，才從「單一來源」淡到「兩個來源」' },
      { id: 'e2', when: '有來源離開', then: '先維持兩個來源', effect: 'hold', to: 'C2', wire: 'seg:C1', later: '它的聲音淡完、保留的聲音也讀完，才放掉' },
    ],
    lead: '人聲和伴奏在這裡會合。兩個都在時伴奏讓一點位置給人聲；看的是來源「被預期」，不是歌手此刻有沒有出聲，所以換氣時伴奏不會忽大忽小。',
    rules: ['「都在」看來源是否被預期（拿到麥克風 E1、伴奏連上 B5），不看此刻的音量；只有離開的那一方例外，要等它自己淡完（下面第 3 條）。'],
    src: [src('src/mix-bus.ts', 1, 120), src('src/server.ts', 151, 151)],
    clause: '8.4',
  },
  C2: {
    short: '加總', kind: '選擇', tier: 'main', q: '加總後的樣本有效、沒超界嗎？',
    exits: [
      { id: 'main', line: true, when: '正常', then: '送往聽眾和錄音', effect: 'on', to: 'C3', wire: 'seg:C2' },
      { id: 'e0', when: '不是數字', then: '改成 0', effect: 'on', to: 'C3', wire: 'seg:C2', later: '計數' },
      { id: 'e1', when: '超出 ±1', then: '截掉，記為爆音', effect: 'on', to: 'C3', wire: 'seg:C2', why: '這才是聽得到的失真；人聲的限幅器（A15）就是為了不走到這一步' },
    ],
    lead: '這一格的人聲和伴奏加在一起，就是房間聽到的聲音。最後一道檢查只防兩件事：壞掉的數字，和超出範圍。',
    rules: [
      '順序：殘響（預設關，只加在人聲）→ 加總 → 輸出音量控制（預設關）。',
      '每格之後：人聲、伴奏各自數連續缺口，第 11 格起算「不可播」（給測量和麥克風狀態用）；人聲歷史留 3 秒，伴奏留 5.47 秒（提示音搜尋要用）。',
    ],
    src: [src('src/audio-session.ts', 1430, 1475)],
    clause: '8.5、8.6',
  },
  C3: {
    short: '送給聽眾', kind: '選擇', tier: 'main', q: '這格要送給這位聽眾嗎？',
    exits: [
      { id: 'main', line: true, when: '送', then: '送出', effect: 'on', to: 'C4', wire: 'seg:C3', result: 'PCM；開了 Opus 時用 Opus（預設關）' },
      { id: 'e0', when: '會超過 200 ms 緩衝', then: '丟掉這格', effect: 'hole', to: null, why: '主機給這位聽眾的送出緩衝用時間算，上限 200 ms' },
      { id: 'e1', when: '這位聽眾未確認的聲音超過 1 秒', then: '先停送', effect: 'hole', to: null, why: '聽眾頁會回報收到哪裡；已送出、還沒確認收到的聲音超過 1 秒，而且距上次送出不到 500 ms，表示在主機看不到的地方塞住了', later: '每 500 ms 仍送一格試探' },
      { id: 'e2', when: '聽眾頁要有位置的格式', then: '這格沒有就不送', effect: 'drop', to: null },
    ],
    lead: '每位聽眾各自判斷：網路慢的那位只會丟掉自己的格，不會拖慢別人，也不會讓主機越積越多。',
    rules: ['這些判斷只影響這一位聽眾。'],
    src: [src('src/relay-socket-server.ts', 340, 395), src('src/monitor-backpressure.ts', 1, 68)],
    clause: '13.1',
  },
  C4: {
    short: '聽眾頁收到', kind: '選擇', tier: 'main', q: '這格接得上嗎？',
    exits: [
      { id: 'main', line: true, when: '正好接上', then: '接受', effect: 'on', to: 'C5', wire: 'seg:C4', result: '回報送達（C3 用來判斷有沒有塞住）' },
      { id: 'e0', when: '格式錯、或比預期早', then: '丟', effect: 'drop', to: null, why: '舊的或重複的格，不往回' },
      { id: 'e1', when: '比預期晚', then: '從新的開始', effect: 'on', to: 'C5', wire: 'seg:C4', why: '中間缺了', result: '丟掉排隊中的舊聲音，2 ms 收邊後接上' },
      { id: 'e2', when: '混音代數變了', then: '重置播放', effect: 'on', to: 'C5', wire: 'seg:C4' },
      { id: 'e3', when: '音訊沒在跑', then: '不排隊', effect: 'hold', to: null, why: '例如頁面在背景', later: '恢復時若中間丟過，從最新處重新開始' },
    ],
    lead: '聽眾手機上的頁面收到一格，先看它接不接得上前一格。寧可跳到最新，也不要把舊的聲音排在後面越聽越晚。',
    rules: ['第一格直接接受。送達回報在接收檢查之後、播放之前就送出。'],
    src: [src('public/monitor-pcm-continuity.js', 1, 161), src('public/listen.js', 400, 460)],
    clause: '13.2',
  },
  C5: {
    short: '聽眾頁播放', kind: '選擇', tier: 'main', q: '緩衝夠播嗎？',
    exits: [
      { id: 'main', line: true, when: '夠', then: '播', effect: 'on', to: null },
      { id: 'e0', when: '開始前還沒存夠', then: '等', effect: 'hold', to: null, why: '緩衝起始 100 ms，範圍 80–250 ms' },
      { id: 'e1', when: '播空了', then: '補一下或淡出', effect: 'hole', to: null, result: '有足夠歷史、找得到音高 → 重複週期最多 40 ms；否則 2 ms 淡到 0', later: '1 秒內下一格到了 → 緩衝加 50 ms（或加到抖動所需）' },
      { id: 'e2', when: '排太多', then: '剪掉多的', effect: 'on', to: null, why: '排隊超過 2 秒 → 丟最舊的；每 10 秒看一次排隊最低點，比目標多 >20 ms → 剪掉多的（5 ms 交叉淡化）' },
    ],
    lead: '聽眾頁自己留一小段緩衝，吸收網路抖動。抖得多就多留，穩了再慢慢減；多出來的延遲會剪掉，不會一直累積。',
    close: '輸出這段走完：每位聽眾各自丟掉跟不上的格、各自調緩衝；房間的混音不會因為某位聽眾慢而改變。',
    rules: [
      '每收到一格：依抖動估計提高緩衝，只升不降；穩定播放 30 秒才降 10 ms，但不低於抖動所需。',
    ],
    src: [src('public/playback-worklet.js', 278, 433)],
    clause: '13.3',
  },
  C6: {
    short: '寫進錄音', kind: '選擇', tier: 'main', q: '這格要寫進錄音嗎？',
    exits: [
      { id: 'main', line: true, when: '在錄', then: '寫入', effect: 'on', to: null },
      { id: 'e0', when: '不在錄或在開始點前', then: '不寫', effect: 'drop', to: null, why: '沒在錄、寫檔器不存在或不是這次錄音' },
      { id: 'e1', when: '到了停止點', then: '收尾', effect: 'on', to: 'C7', wire: 'seg:C6', why: '停止點那格不寫；空間不夠、混音停止也在已寫處收尾，保留已錄的' },
      { id: 'e2', when: '缺開始點、代數變了或寫入出錯', then: '錄音失敗', effect: 'drop', to: null },
      { id: 'e3', when: '寫入成功', then: '也交給分軌', effect: 'side', to: null, why: '有錄音識別碼', later: '分軌取自最終輸出音量處理之前；分軌寫入失敗只停分軌，不代表主檔失敗' },
    ],
    lead: '錄音是時間軸上的一段窗：從按下時的下一格開始，到停止點為止。換麥克風主人或斷線都不會自動停錄，只會記進品質紀錄。',
    rules: [
      '開始點：從「現在」所在的下一格開始；之前已混好、還在送出的舊格不會進錄音（E8）。',
      '品質判定：人聲或伴奏不可用、有洞、讀到盡頭累計 ≥250 ms，或輸出爆音 ≥20 ms → 「受損」；未達門檻、手機輸入爆音或缺口、用的是估計值、測量過時、對齊偏離 Robot 對應超過 40 ms 等 → 「待檢查」；都沒有 → 「乾淨」。',
    ],
    src: [src('src/take-controller.ts', 371, 430), src('src/take-quality.ts', 200, 260), src('src/take-stems.ts', 241, 285)],
    clause: '14.2、14.3、14.4、14.6',
  },
  C7: {
    short: '收尾核對', kind: '關卡', tier: 'main', q: 'WAV 完成、樣本數對得上嗎？',
    exits: [
      { id: 'main', line: true, when: '對得上', then: '完成這筆錄音', effect: 'on', to: null },
      { id: 'e0', when: '樣本數不符', then: '捨棄', effect: 'drop', to: null, result: '標記失敗，捨棄暫存描述與成品' },
      { id: 'e1', when: '暫存描述存不了', then: '仍嘗試完成 WAV', effect: 'on', to: null, later: '回報儲存錯誤' },
    ],
    lead: '收尾時拿檔案裡的樣本數，和這次錄音記下的混音樣本數對帳。對不上就不算錄完。',
    close: '錄音這段走完：只有帳對得上的 WAV 才留下；品質評語是另一份紀錄，不能代替這道檢查。',
    rules: ['音質評語（C6 的品質判定）不能代替這道檢查。'],
    src: [src('src/take-controller.ts', 569, 659)],
    clause: '14.5',
  },
  // ── 事件：誰拿麥克風 ──（server.ts、participant-session.ts、mic-owner-transition.ts）
  E1: {
    short: '拿到麥克風', kind: '關卡', tier: 'event', q: '麥克風可以給這個人嗎？',
    exits: [
      { id: 'main', line: true, when: '空著', then: '拿到', effect: 'on', to: 'E2', jump: true, result: '記下新主人，開始等這支手機的聲音', later: '從空著變成有人拿，也算換主人' },
      { id: 'e0', when: '本來就是自己的', then: '照舊', effect: 'on', to: 'E4', jump: true, why: '斷線後接回，或手機重開了收音', result: '不算換主人；聲音能不能接著用，另外判斷' },
      { id: 'e1', when: '接手，還是原本看到的那個人', then: '換人', effect: 'on', to: 'E2', jump: true, result: '原本那支手機收到通知，停止收音' },
      { id: 'e2', when: '接手，但已經換了別人', then: '不給', effect: 'drop', to: null, why: '確認之後、主機收到之前，麥克風又換了主人', result: '現在拿著的人照唱；畫面改寫新主人的名字，可以重新確認' },
      { id: 'e3', when: '別人拿著，沒說要接手', then: '不給', effect: 'drop', to: null, why: '按下時畫面還以為空著，另一個人先拿到了', result: '回報「忙碌」，這支手機停止收音' },
    ],
    lead: '手機先把麥克風打開，才向主機登記；打不開就不會登記，原本的人照唱。要接手時，手機會附上「我看到現在是誰拿著」，主機拿它和當下的主人比對。',
    rules: [
      '先看登記是否完整：參與者身分驗證過、取樣率有效、封包格式支援；少一樣就不往下判。',
      '接手時麥克風剛好空出來，也直接拿到。',
      '拿到以後，混音開始預期有人聲。混音時鐘不在這裡啟動：要等第一段人聲到，或伴奏先連上。',
    ],
    src: [src('src/participant-session.ts', 153, 211), src('src/server.ts', 4203, 4247), src('src/server.ts', 4000, 4100)],
    clause: '4.1、4.8',
  },
  E2: {
    short: '換人', kind: '選擇', tier: 'event', q: '歌也要交給新主人的手機嗎？',
    exits: [
      { id: 'main', line: true, when: '別支手機在放', then: '準備交接', effect: 'on', to: 'E12', jump: true, result: '新的手機先載入、對好位置；準備好以前，原本那支繼續放', later: '20 秒沒準備好、確認後 5 秒沒播起來，或全程超過 30 秒，就放棄交接，歌留在原本那支' },
      { id: 'e0', when: '已經由這支在放', then: '不用交', effect: 'on', to: null, why: '例如放下後又自己拿回來，歌一直在同一支手機' },
      { id: 'e1', when: '沒有歌在回報進度', then: '不用交', effect: 'on', to: null, why: '還沒有人放歌，沒有東西可以接' },
      { id: 'e2', when: '找不到該用的分頁', then: '不交', effect: 'hold', to: null, why: '新主人沒開著放歌的頁面；或開了好幾個，看不出剛才是在哪一個按的麥克風', result: '歌留在原本那支手機' },
    ],
    lead: '換了主人，有些事不用判斷，一定會做：晚多少作廢，新的聲音從頭量（D1）；人聲音量換成新主人的設定；還沒完成的換歌指令取消；錄音不停，只在品質紀錄記一筆。要判斷的只有歌。',
    rules: [
      '順序：取消換歌指令 → 換上新主人的音量 → 接上新的聲音來源、停掉舊的 → 測量作廢 → 才開始交接歌曲。',
      '上一位的時間軸清空；接縫只把最後的聲音收平，不會混進新主人的聲音。',
      '備援估算（D12）學到的差也清掉；這支麥克風以前量過的話，可以沿用它自己的紀錄。',
      '開了好幾個分頁時，用 10 秒內按過麥克風的那一個；都沒有就不猜。',
    ],
    src: [src('src/mic-owner-transition.ts', 47, 87), src('src/server.ts', 1472, 1555), src('src/song-session.ts', 7, 24), src('src/song-session.ts', 178, 187), src('src/playback-transport-runtime.ts', 90, 113)],
    clause: '4.3',
  },
  E3: {
    short: '放下或離開', kind: '選擇', tier: 'event', q: '麥克風空了，混音還要繼續嗎？',
    exits: [
      { id: 'main', line: true, when: '伴奏還在', then: '繼續', effect: 'on', to: null, mix: '已經收到的人聲播完才退場，之後只剩伴奏', later: '錄音也繼續；沒人拿麥克風的時間不算人聲缺失' },
      { id: 'e0', when: '伴奏也不在', then: '混音停止', effect: 'drop', to: 'E14', jump: true, why: '兩路都沒有了；伴奏剛斷線的 10 秒內還算在', timeline: '兩條都清空，下次從頭算' },
    ],
    lead: '麥克風空出來有三種情形：按下放下，主機立刻收回；整個人離開房間，等 5 秒；只有麥克風斷線，由 E4 決定。空了以後，晚多少作廢，但沒有新主人就不重量；人聲音量先留著。',
    rules: [
      '還沒完成的換歌指令一律取消。',
      '正在準備的歌曲交接：放下或離開會取消；麥克風斷線到期不會，因為放歌的頁面可能還好好的。',
      '離開房間的意思是：這個人的每一條連線都斷了，滿 5 秒沒有任何一條回來。',
      '拿著麥克風時重新整理頁面，頁面回來後會自己放下，不會佔著。',
    ],
    src: [src('src/server.ts', 759, 789), src('src/server.ts', 2380, 2387), src('src/participant-session.ts', 213, 260), src('src/mic-owner-transition.ts', 67, 87), src('public/presence.js', 296, 302)],
    clause: '4.3、4.8',
  },
  E4: {
    short: '麥克風斷線', kind: '選擇', tier: 'event', q: '斷線的人，麥克風還留著嗎？',
    exits: [
      { id: 'main', line: true, when: '5 秒內接回', then: '留著，接著用', effect: 'on', to: null, why: '同一個人、同一段收音', result: '時間軸和已經量好的晚多少都留著', later: '幾百毫秒內接回，中間漏的聲音還來得及補送；再久就留成洞' },
      { id: 'e0', when: '接回，但收音重開過', then: '留著，重新量', effect: 'hole', to: 'D1', jump: true, why: '樣本位置從頭算，和之前接不起來', timeline: '人聲這條清空重來', result: '之前量到的值立刻停用' },
      { id: 'e1', when: '滿 5 秒，聲音還在送', then: '再等 5 秒', effect: 'hold', to: 'E4', jump: true, why: '聲音走另一條路（WebTransport），斷的只是控制訊息', later: '每 5 秒再看一次，沒有次數上限' },
      { id: 'e2', when: '滿 5 秒，沒有聲音', then: '收回', effect: 'drop', to: 'E3', jump: true, later: '手機之後才連回來：還空著就重新拿到，有人拿了就停止收音' },
    ],
    lead: '斷線不等於放下。主機先把麥克風留 5 秒，手機不用人按，自己重連：0.1 秒後試一次，再隔 0.4 秒，之後每隔 1 秒。',
    rules: [
      '斷線當下：正在進行的歌曲比對中斷。WebTransport 還連著，混音就照樣等人聲；沒有的話，不再預期人聲。',
      '這個人的每一條連線都斷滿 5 秒，就當作離開房間，不管聲音還在不在送（E3）。',
      '這 5 秒內，別人仍可以確認接手（E1）；一接手就不再等。',
      '5 秒是預設值，架設的人可以改（RELAY_MIC_TRANSPORT_GRACE_MS）。',
    ],
    src: [src('src/server.ts', 678, 746), src('src/mic-runtime.ts', 224, 302), src('src/participant-session.ts', 236, 260), src('public/reconnect-backoff.js', 1, 54)],
    clause: '4.2、4.4、4.5',
  },
};
export const detailedOrder = ['A1', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'A10', 'A11', 'A12', 'A13', 'A14', 'A15', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'D10', 'D11', 'D12', 'B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'C0', 'C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'E1', 'E2', 'E3', 'E4'];

// ── 案例：第 43 包 ─────────────────────────────────
// 每一步列出這一刻每一包走過的出口（node:main|skip|e0…|side）與最後的位置。
// 位置：out＝寫進時間軸；A8＝暫存；lost／late／invalid＝這一號沒寫進去。
// 寫進時間軸後都會經過 A13：留缺口的那一段（A12:e0）觸發補音
const tail = (a11 = 'A11:main', a12 = 'A12:main') => ['A9:main', 'A10:main', a11, a12, a12 === 'A12:e0' ? 'A13:e0' : 'A13:main'];
const first41 = { seq: 41, path: ['A5:main', 'A6:e0', 'A7:skip', ...tail('A11:e0')], at: 'out' };
const direct = (seq, a12) => ({ seq, path: ['A5:main', 'A7:skip', ...tail('A11:main', a12)], at: 'out' });
const held = (seq) => ({ seq, path: ['A5:main', 'A7:main'], at: 'A8' });
// 放行：缺的到了（A8:main）或判遺失後（A8:e1）都走同一條回線
const released = (seq, a12, via = 'A8:main') => ({ seq, path: [via, ...tail('A11:main', a12)], at: 'out' });
const start = [
  { ms: 0, seq: 41, say: '41 是新接收器的第一包：沒有舊接收器可接，用註冊的起始序號；時間軸也是第一次收到，下新錨點。', trips: [first41] },
  { ms: 20, seq: 42, say: '42 正是下一包，照原錨點寫在 41 後面。', trips: [direct(42)] },
];
const hold44 = { ms: 60, seq: 44, say: '44 先到了，但前面還缺 43，先暫存。', trips: [held(44)] };
const hold45 = { ms: 80, seq: 45, say: '45 也暫存。最早暫存的 44 已等 20 ms。', trips: [held(45)] };

export const cases = [
  {
    id: 'reordered', t: '晚到，趕上',
    steps: [...start, hold44,
      { ms: 70, seq: 43, say: '43 到了，正是下一包，直接交出；暫存的 44 接得上，一起交出。', trips: [direct(43), released(44)] },
      { ms: 80, seq: 45, say: '45 正是下一包，交出。', trips: [direct(45)] }],
    result: '43 晚到 10 ms，但在判定前趕上。第三格聲音完整。',
  },
  {
    id: 'requested', t: '請補送後到齊',
    steps: [...start, hold44,
      { ms: 79, seq: null, say: '計時器檢查：43 登記缺號才 19 ms，不到 20 ms，還不請補送（可能只是順序亂了）。', trips: [{ seq: 44, path: ['A8:e0'], at: 'A8' }] },
      { ms: 80, seq: 45, say: '45 到，也暫存。43 已登記滿 20 ms，可請求、有額度 → 請手機補送 43。', trips: [held(45), { seq: 43, path: ['A8:side'], at: null }] },
      { ms: 105, seq: 43, say: '43 到了（紀錄模擬補送後的抵達，沒有真的手機），重新走驗收，正是下一包；連同 44、45 一起交出。', trips: [direct(43), released(44), released(45)] }],
    result: '這裡混音還有餘裕，可以多等，期限放寬到 600 ms；43 在請求後 25 ms 到，聲音完整。紀錄驗證的是「請求在 80 ms 發出、43 在 105 ms 到」，不驗證它是不是手機重送的那一份。',
  },
  {
    id: 'lost', t: '判定遺失',
    steps: [...start, hold44, hold45,
      { ms: 99, seq: null, say: '計時器檢查：44 才等了 39 ms，還沒到期，繼續等。', trips: [{ seq: 44, path: ['A8:e0'], at: 'A8' }] },
      { ms: 100, seq: null, say: '計時器檢查：44 已等滿 40 ms → 43 判遺失。44 寫入時開頭比結尾晚一包，留下缺口，A13 馬上依 42 的聲音補上這 20 ms；45 接在後面。', trips: [{ seq: 43, path: ['A8:e1'], at: 'lost' }, released(44, 'A12:e0', 'A8:e1'), released(45, 'A12:main', 'A8:e1')] }],
    result: '第三格缺 960 個樣本（20 ms），A13 合成補上 960 個樣本：聽起來接得上，紀錄上仍算缺失。後面的 44、45 仍在原本的位置。',
    loss: 43,
  },
  {
    id: 'late', t: '判失後才到',
    steps: [...start, hold44, hold45,
      { ms: 100, seq: null, say: '計時器檢查：44 已等滿 40 ms → 43 判遺失，放行 44、45。', trips: [{ seq: 43, path: ['A8:e1'], at: 'lost' }, released(44, 'A12:e0', 'A8:e1'), released(45, 'A12:main', 'A8:e1')] },
      { ms: 101, seq: 43, say: '43 原包到了，晚 1 ms。已經判過遺失，記「遲到」，不用。', trips: [{ seq: 43, path: ['A5:main', 'A7:e0'], at: 'late' }] }],
    result: '晚到的原包不回填；那 20 ms 已經由 A13 合成補上，紀錄上仍缺 960 個樣本。',
    loss: 43,
  },
  {
    id: 'beforeFlush', t: '過了期限但還沒檢查',
    steps: [...start, hold44, hold45,
      { ms: 101, seq: 43, say: '43 一樣在 101 ms 到。這次 100 ms 那一刻沒有檢查，43 還沒被判遺失 → 正是下一包，直接交出，連同 44、45。', trips: [direct(43), released(44), released(45)] }],
    result: '和「判失後才到」同一刻抵達，結果相反：差別只在 100 ms 那次檢查有沒有發生。第三格聲音完整。',
    pair: 'late',
  },
  {
    id: 'invalid', t: '位置重疊',
    steps: [...start,
      { ms: 40, seq: 43, say: '43 序號正確，但開頭在 1800，比 42 的結尾 1920 早 → 這包不用，序號照走。', trips: [{ seq: 43, path: ['A5:main', 'A7:skip', 'A9:e0'], at: 'invalid' }] },
      { ms: 60, seq: 44, say: '44 正是下一包。它的開頭在 2880，已寫結尾在 1920 → 中間留下缺口，A13 合成補上。', trips: [direct(44, 'A12:e0')] },
      { ms: 80, seq: 45, say: '45 接在後面寫入。', trips: [direct(45)] }],
    result: 'A9 只把 43 擋下；缺口是 44 寫入時，在 A12 才確定的：1920–2880，960 個樣本，由 A13 補上。',
    loss: 43,
  },
];
