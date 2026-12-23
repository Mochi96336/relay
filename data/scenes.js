// L1「一次錄音」的母腳本：幕的順序、每幕的結論句、說明、用到的元件與機制、證據等級。
// 畫面在 js/scenes/<站>.js，以幕 id 對應。文字只寫在這裡。
//
// 文字裡的 {{名稱}} 由 js/story.js 從 data/replay.json 填入，數字不寫死。
//
// 欄位：
//   title     一句結論（主角）
//   body      一到兩句說明
//   ids       用到的 L2 機制
//   components 用到的 L0 元件
//   evidence  run｜replay｜static｜teaching｜proposal（畫面上的數字從哪來）
//   branch    分岔：主線先走正常的路，分岔出去看壞情況，再回來
//   listen    讀者按了才播的聲音
//   pause     讀完停一拍（捲動距離加長）
//   ask       [問題, 機制圖譜的問題 id]：讀完這一幕，值得追問的下一個問題

export const stations = [
  { id: 'prologue', n: '序', name: '兩個播放器', short: '序幕' },
  { id: 'capture', n: '1', name: '收音', short: '收音' },
  { id: 'transport', n: '2', name: '傳輸', short: '傳輸' },
  { id: 'measure', n: '3', name: '測量', short: '測量' },
  { id: 'arbitrate', n: '4', name: '採用', short: '採用' },
  { id: 'read', n: '5', name: '對齊', short: '對齊' },
  { id: 'mix', n: '6', name: '混音', short: '混音' },
  { id: 'take', n: '7', name: '錄音', short: '錄音' },
];

export const scenes = [
  // ── 序幕：兩個播放器 ────────────────────────────────
  {
    id: 'p1', head: ['2 台播放器', '同一首歌：手機播給歌手聽，Robot 錄下來當伴奏。'], station: 'prologue',
    title: '同一首歌，在兩台機器上各播一次。',
    body: '歌手戴著耳機，跟著手機上的 YouTube 唱。另一台機器 Robot 也播同一首歌，它播出的聲音不給人聽，直接錄下來當伴奏。',
    components: ['ph-song', 'r-player'], ids: ['M01'], evidence: 'teaching',
  },
  {
    id: 'p2', head: ['80 ms', '同一刻，Robot 比手機多播了這麼多。'], station: 'prologue',
    title: '兩邊播同一首歌，進度卻差了一點。',
    body: 'Robot 跟著房間的指令播、停、跳，但兩個播放器沒辦法剛好同步，這段差距叫「播放器差」。',
    components: ['ph-song', 'r-player', 'h-song'], ids: ['M01', 'M02'], evidence: 'teaching',
  },
  {
    id: 'p3', head: ['這一拍', '歌手跟著手機上的那一拍唱。'], station: 'prologue',
    title: '歌手跟的是手機上的拍子。',
    body: '人聲的每個字，落在歌手耳朵聽到的那一拍上。圖上標出其中一拍，後面每一站都看同一拍。',
    components: ['ph-song', 'ph-capture'], ids: [], evidence: 'teaching',
  },
  {
    id: 'p4', head: ['80 ms ＋ ？', '播放器差之外，人聲還要走一段路才到主機。'], station: 'prologue',
    title: '要把人聲放到 Robot 的伴奏上，得先知道差多少。',
    body: '這一拍到主機時，已經比 Robot 的同一拍晚了：一部分來自播放器差，一部分是聲音從麥克風傳到主機花的時間。接下來七站，看 Relay 怎麼量出這段差距，再補回來。',
    components: ['h-mixer'], ids: ['E01'], evidence: 'teaching', pause: true,
  },

  // ── 1 收音 ──────────────────────────────────────────
  {
    id: 'c1', station: 'capture',
    title: '麥克風把聲音變成一連串數字。',
    body: '每秒 48,000 個。放大這一拍，就能看到波形是由一個個點組成的。',
    components: ['ph-capture'], ids: ['C05'], evidence: 'teaching',
  },
  {
    id: 'c2', station: 'capture',
    title: '瀏覽器每次交出 128 個點，大約 2.7 毫秒。',
    body: '收音程式一次拿 128 個點，這是瀏覽器音訊固定的大小。',
    components: ['ph-capture'], ids: ['C05'], evidence: 'static', consts: ['renderQuantum'],
  },
  {
    id: 'c3', station: 'capture',
    title: '湊滿 20 毫秒，裝成一個封包。',
    body: '這個例子每包要 960 點。前七批共 896 點，第八批取 64 點就滿了。剩下的 64 點接到下一包。',
    components: ['ph-capture'], ids: ['C05', 'C06'], evidence: 'static', consts: ['chunkMs', 'opusFrame'],
  },
  {
    id: 'c4', ask: ['如果麥克風一直送回 0，Relay 也會當成斷線嗎？', 'cap-gap'], station: 'capture', branch: '如果麥克風突然沒有聲音進來？',
    title: '沒有聲音進來，時間也照樣往前算。',
    body: '收音途中如果輸入中斷，空出來的部分會補零，並記下這裡是補的。主機靠點數對時間，少算一段，後面的聲音都會錯位。',
    components: ['ph-capture'], ids: ['C01', 'C03'], evidence: 'static',
  },
  {
    id: 'c5', station: 'capture', branch: '如果麥克風突然沒有聲音進來？',
    title: '輸入中斷後，2 毫秒內淡出。',
    body: '聲音突然歸零，會聽到喀的一聲。Relay 從中斷前最後一個點開始，慢慢降到零。',
    components: ['ph-capture'], ids: ['C02', 'C04'], evidence: 'static', consts: ['inputGapDeclickMs'],
  },

  // ── 2 傳輸 ──────────────────────────────────────────
  {
    id: 't1', head: ['#145', '序號用來找缺包，位置決定聲音放回哪裡。'], station: 'transport',
    title: '每個封包都帶著序號和位置。',
    body: '序號告訴主機少了哪一包。位置記下這包第一個點是從收音開始算起的第幾點，主機靠它把聲音放回去。',
    components: ['ph-capture', 'h-ingress'], ids: ['T03', 'T04', 'T11'], evidence: 'static',
  },
  {
    id: 't2', head: ['600 ms', '預留這麼久；晚到的封包還來得及排回去。'], station: 'transport',
    title: '封包可能晚到或亂序，所以主機先等一下再讀。',
    body: '這個例子預留了 600 毫秒。晚到的封包只要在主機判定遺失前趕到，就能回到自己的位置。主機檢查時，如果已經到期又還沒收到，才跳過這包，繼續處理後面的聲音。',
    components: ['h-ingress', 'h-mixer'], ids: ['T05', 'T09'], evidence: 'static', consts: ['prebufferMs'],
  },
  {
    id: 't3', head: ['25 次／秒', '補送額度。重試之後要留 5 次給新缺口。'], station: 'transport', branch: '如果一個封包在路上掉了？',
    title: '主機可以請手機補送，但次數有限。',
    body: '主機發現跳號，會先看能不能補送。這裡每秒補充 25 次額度，重試後要留下 5 次給新缺口。同一包最多要求兩次。',
    components: ['h-ingress', 'ph-capture'], ids: ['T06', 'T07', 'T08', 'T12'], evidence: 'static', consts: ['retransmitRequestsPerSecond', 'retransmitReserve', 'retransmitAttempts'],
  },
  {
    id: 't4', ask: ['同樣缺一小段，為什麼人聲補、伴奏留白？', 'read-gap'], head: ['40 ms', '補送趕不上：用前面的音高接上，仍記為缺失。'], station: 'transport', branch: '如果一個封包在路上掉了？',
    title: '補送來不及時，用前面的聲音補上。',
    body: '這裡連掉兩包，缺了 40 毫秒。離播出只剩 60 毫秒時，主機用前一小段人聲的音高接續，再慢慢淡掉。聽起來連續，原始資料仍有缺口。',
    components: ['h-ingress', 'h-mixer'], ids: ['T10', 'E09'], evidence: 'run', evidenceNote: 'Relay 的 concealGap，合成人聲',
    consts: ['retransmitHeadroomMs', 'concealHistoryMs'],
    listen: { label: '聽 40 毫秒的缺口', items: [['原本', 'gap-original.wav'], ['直接靜音', 'gap-silent.wav'], ['Relay 補上', 'gap-concealed.wav']] },
  },
  {
    id: 't5', ask: ['同一段又送來時，主機怎麼只接上新的部分？', 'tr-late'], head: ['原位', '照收音位置排回去，晚到的也落在自己的位置。'], station: 'transport',
    title: '封包拆開，每個點回到它原本的位置。',
    body: '主機替每位歌手留一條時間軸。每個點放在哪裡，看的是收音時的位置，和什麼時候送到無關。缺過的地方會留下標記。',
    components: ['h-ingress', 'h-mixer'], ids: ['P01', 'P02', 'T09'], evidence: 'static',
  },

  // ── 3 測量 ──────────────────────────────────────────
  {
    id: 'm1', station: 'measure',
    title: '人聲和伴奏都到了主機，但同一拍沒有對齊。',
    body: '人聲晚到，是因為播放器差，加上麥克風和網路花的時間；伴奏則從 Robot 送來。要補多少，Relay 有三種量法。',
    components: ['h-timing'], ids: ['B09', 'K04', 'F02'], evidence: 'teaching',
  },
  {
    id: 'm2', station: 'measure',
    title: '量法一：播一段只有三個音的提示音。',
    body: '這裡改用手機喇叭放聲音，麥克風錄得到。Do、Mi、Sol 三個音相隔 125 和 205 毫秒，間距不同，錯開時就不容易三個都對上。',
    components: ['ph-probe', 'h-timing'], ids: ['B06'], evidence: 'run', evidenceNote: 'Relay 的 generateProbeReference',
    listen: { label: '聽提示音', items: [['提示音', 'chime.wav']] },
  },
  {
    id: 'm3', station: 'measure',
    title: '主機在錄到的聲音裡找出提示音。',
    body: '手機喇叭播出提示音，被自己的麥克風錄到，混在歌聲裡。主機把提示音的樣子沿著錄音滑過去，每 5 毫秒算一次有多像。',
    components: ['h-timing', 'ph-capture'], ids: ['B07'], evidence: 'run', evidenceNote: 'Relay 的 locateProbe，合成錄音',
    listen: { label: '聽麥克風錄到的（提示音在 0.9 秒）', items: [['錄到的聲音', 'probe-in-voice.wav']] },
  },
  {
    id: 'm4', ask: ['提示音為什麼要排成三個不等距的音？', 'ms-chime'], station: 'measure',
    title: '找到最像的位置後，再確認三個音都從這裡開始。',
    body: '歌手也可能唱到相同的音高，所以主機還會看每個音出現時，強度是否升到原先的 1.2 倍。第二個候選位置有一個音反而變弱，因此不採用。',
    components: ['h-timing'], ids: ['B08'], evidence: 'run', evidenceNote: 'Relay 的 weakestNoteStart', consts: ['minNoteStart'],
  },
  {
    id: 'm5', station: 'measure',
    title: '人聲晚了多少，還要算進播放器的時間差。',
    body: '提示音走人聲這條路花了 245 毫秒，走伴奏那條花了 130 毫秒，相差 115 毫秒。這個例子裡，手機又比 Robot 慢了 80 毫秒，所以提示音量到的是晚 195 毫秒。',
    components: ['h-timing'], ids: ['B09', 'B03'], evidence: 'teaching',
  },
  {
    id: 'm6', station: 'measure',
    title: '量法二：直接拿歌曲本身比對。',
    body: '麥克風也錄到喇叭漏出來的歌。先跟 Robot 的伴奏比，找出最像的位置。差距夠明顯、支持的頻帶夠多，再分五段確認。這次設定延遲 {{contentTrue}} 毫秒，分段確認後得到 {{contentLag}} 毫秒。',
    components: ['h-timing'], ids: ['K01', 'K03', 'K04', 'K05', 'K06'], evidence: 'run', evidenceNote: 'Relay 的 analyzeTimingCalibration，合成歌曲',
  },
  {
    id: 'm7', ask: ['最高分為什麼還會被拒絕？要過哪幾關？', 'ms-k-reject'], station: 'measure', branch: '如果歌太規律？',
    title: '每一拍都一樣時，無法判斷對到哪一拍。',
    body: '鼓點完全規律時，差一拍和對齊的分數幾乎一樣。最高的兩個候選差不到 0.05，Relay 就不採用這次結果。圖上是同一段人聲，只是換成規律的伴奏。',
    components: ['h-timing'], ids: ['K05'], evidence: 'run', evidenceNote: 'Relay 的 analyzeTimingCalibration 拒絕',
  },
  {
    id: 'm8', station: 'measure',
    title: '量法三：用兩邊播放器報的位置推算，只當備援。',
    body: '兩邊都回報「歌在第幾秒時，錄到哪個樣本」。兩個樣本在主機時間軸上的落點差，加上歌曲位置差，就是估算。這個方法看不到手機出聲、喇叭到麥克風那一段。有實際測量時，主機會記下這段差；沒有時，就用這支麥克風前五次的中位數補上。',
    components: ['h-timing', 'ph-song', 'r-player'], ids: ['F01', 'F02', 'F03', 'F04', 'F05'], evidence: 'teaching',
  },

  // ── 4 採用 ──────────────────────────────────────────
  {
    id: 'a1', head: ['190 ms？', '新結果先當候選，核對是哪首歌、哪次收音。'], station: 'arbitrate',
    title: '量到新結果，先確認它還適用。',
    body: '分析完成時，房間可能已經換歌或換人。主機先核對這筆結果屬於哪首歌、哪次收音，再決定怎麼用。',
    components: ['h-authority'], ids: ['A01', 'A03'], evidence: 'static',
  },
  {
    id: 'a2', ask: ['「暫停」和「撤銷」都沒有新結果，差在哪？', 'arb-hold'], head: ['195 → 190', '確認之後才換上；舊的留著當退路。'], station: 'arbitrate',
    title: '新結果確認後，才換掉舊的。',
    body: '圖中先沿用提示音的結果。另一種情況下，歌曲比對可以先暫用，調整當下的人聲。暫用的數字還不能寫進裝置記憶。',
    components: ['h-authority'], ids: ['A01', 'A02'], evidence: 'static',
  },
  {
    id: 'a3', head: ['撤回', '換歌之後，上一首的比對結果不再適用。'], station: 'arbitrate', branch: '如果換了一首歌？',
    title: '換了歌，上一首的比對結果就失效了。',
    body: '這次麥克風和播放路徑都沒變。主機撤回歌曲 A 的結果，先沿用仍適用的提示音結果，等歌曲 B 重新比對。',
    components: ['h-authority'], ids: ['A03', 'A05', 'M03'], evidence: 'static',
  },
  {
    id: 'a4', head: ['+190 ms', '交給讀取頭的目標。決定了，還要等它移過去。'], station: 'arbitrate',
    title: '採用的結果，變成給讀取頭的目標。',
    body: '「人聲往前讀 190 毫秒」交給下一站。目標交出去以後，讀取位置還要一點時間才會移到那裡。',
    components: ['h-authority', 'h-mixer'], ids: ['A04'], evidence: 'static',
  },

  // ── 5 對齊 ──────────────────────────────────────────
  {
    id: 'r1', station: 'read',
    title: '同一拍，在人聲軌上晚了 190 毫秒。',
    body: '例如伴奏讀到 10.000 秒，對應的人聲在 10.190 秒。只要兩段聲音都已經收到，主機就能同時讀出這兩點。',
    components: ['h-mixer'], ids: ['E01'], evidence: 'teaching',
  },
  {
    id: 'r2', ask: ['已經量到要移動 190 ms，為什麼人聲還不能立刻移過去？', 'read-three'], station: 'read',
    title: '最多能往前讀多少，要看聲音收到哪裡。',
    body: '圖中保留 200 毫秒安全距離。當最新資料只到 +300 毫秒，可讀上限就降到 +100 毫秒，離目標還差 90 毫秒。',
    components: ['h-mixer'], ids: ['E02', 'E03'], evidence: 'teaching', consts: ['advanceSafetyMs'],
  },
  {
    id: 'r3', station: 'read',
    title: '差距小時，慢慢移過去。',
    body: '差 20 毫秒以內，讀取頭每秒多走或少走 2 毫秒（0.2%）。音高的變化小到聽不出來，10 毫秒要走 5 秒。',
    components: ['h-mixer'], ids: ['E06', 'E07'], evidence: 'static', consts: ['walkFraction', 'walkLimitMs'],
  },
  {
    id: 'r4', station: 'read',
    title: '差距大時，盡量等歌聲變輕再跳。',
    body: '超過 20 毫秒時，主機會先等歌聲變小，再一次移過去。等滿一秒後，音量接近先前低點也可能跳；最多等三秒，無法繼續讀時會提早移動。',
    components: ['h-mixer'], ids: ['E06', 'E08'], evidence: 'static', consts: ['jumpQuietWaitMs', 'quietestAfterMs', 'crossfadeMs', 'quietPeakDb'], pause: true,
  },
  {
    id: 'r5', ask: ['手機漏錄了一段，時間座標怎麼改，聽到的才不會跳？', 'read-fold'], station: 'read', branch: '如果手機卡了一下？',
    title: '資料突然補進來時，讀取頭不會跟著跳。',
    body: '手機停送後，讀取頭碰到安全邊界就停。這個例子裡，資料恢復時，最新收到的位置一下子向前移；讀取頭仍從原處繼續。',
    components: ['h-mixer', 'h-ingress'], ids: ['E02', 'E04', 'E05', 'E09'], evidence: 'teaching',
  },

  // ── 6 混音 ──────────────────────────────────────────
  {
    id: 'x1', head: ['−1 dBFS', '整理後，人聲最高點不會超過這裡。'], station: 'mix',
    title: '人聲先整理：切掉低頻、調好音量、限住最高點。',
    body: '80 Hz 以下多半是呼吸和碰撞聲，先切掉；照這支麥克風設定的增益放大；限幅器保證不超過 −1 dBFS。架設時還可以打開壓縮器（3 比 1），把太大聲的句子壓下、太小的拉上來。',
    components: ['h-dsp'], ids: ['D01', 'D02'], evidence: 'static', consts: ['lowCutHz', 'compressorRatio', 'limiterDbfs'],
  },
  {
    id: 'x2', ask: ['停唱後的尾音，會錄進分軌嗎？', 'mix-reverb'], station: 'mix',
    title: '可以加一點殘響，音量約比人聲低 18 dB。',
    body: '殘響讓人聲多一點空間感。這個選項預設關閉，架設時可以打開；分開存的人聲軌一律不加。',
    components: ['h-dsp'], ids: ['D03'], evidence: 'run', evidenceNote: 'Relay 的 VoiceReverb，合成人聲', consts: ['reverbWetDb'],
    listen: { label: '聽殘響', items: [['原聲', 'reverb-dry.wav'], ['加殘響', 'reverb-wet.wav']] },
  },
  {
    id: 'x3', station: 'mix',
    title: '對齊之後，人聲和伴奏合成一路。',
    body: '聽眾聽到的就是這一路。可以試聽差 190 毫秒和對齊後的差別。',
    components: ['h-dsp'], ids: ['D04', 'D06'], evidence: 'teaching', evidenceNote: '合成聲音直接錯開相加',
    listen: { label: '聽對齊前後', items: [['差 190 毫秒', 'align-off.wav'], ['對齊', 'align-on.wav']] },
  },
  {
    id: 'x4', ask: ['主機都送完了，為什麼聽眾還聽得比較晚？', 'listen-late'], station: 'mix',
    title: '每位聽眾各自播放同一份混音。',
    body: '某位聽眾的網路卡住時，那邊的播放會停住；恢復後直接接到最新的地方，中間那段不補播。其他人和主機上的錄音不受影響。',
    components: ['h-listen-out', 'l-listen'], ids: ['L01', 'L04'], evidence: 'static',
  },

  // ── 7 錄音 ──────────────────────────────────────────
  {
    id: 'k1', head: ['同一份', '錄音檔取自主機送出的混音。'], station: 'take',
    title: '錄音檔存的是主機送出的混音。',
    body: '主機把同一份混音送給聽眾，也寫進錄音檔。聽眾端之後的卡頓或跳播不會寫進主檔。錄音時不播新的校準提示音，歌曲比對仍可能進行。',
    components: ['h-take', 'h-dsp'], ids: ['R01', 'R02'], evidence: 'static',
  },
  {
    id: 'k2', head: ['找不回', '分軌取自讀出來的人聲；當時沒讀到的字不在裡面。'], station: 'take',
    title: '被跳過的字，人聲分軌裡也沒有。',
    body: '分軌保存成功時，可以分別下載人聲和伴奏。人聲軌沒加殘響，存的是主機當時讀出來的聲音，所以沒讀到的字也不會在裡面。',
    components: ['h-take'], ids: ['R04'], evidence: 'static',
  },
  {
    id: 'k3', ask: ['耳朵沒有聽到缺口，報告為什麼還記上一筆？', 'take-report'], head: ['2 種紀錄', '補音和讀取位置受限，分開記。'], station: 'take',
    title: '聽起來連續，品質報告仍會記下缺失。',
    body: '缺口補上了，原始資料仍少了一段。讀取位置受限是另一種情況，報告會分開記。只看累計時間，看不出是哪個字受影響。',
    components: ['h-take', 'h-status'], ids: ['R05'], evidence: 'teaching',
  },
  {
    id: 'k4', head: ['5 種座標', '同一拍，在每一站用不同的座標找到它。'], station: 'take',
    title: '同一拍在每一站，標示位置的方式都不同。',
    body: '同一拍可以用取樣點、封包序號、房間位置、輸出位置與檔案秒數來找。圖中用一組示意數字，對照這五種座標。',
    components: ['ph-capture', 'h-ingress', 'h-mixer', 'h-dsp', 'h-take'], ids: ['T04', 'P01', 'E01', 'R02'], evidence: 'teaching', pause: true,
  },
];
