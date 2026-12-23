// 總圖的三種構成。每種構成只給座標與分區，元件、流、邊界都來自 data/components.json。
// 座標是「站點」的位置（流線接在這裡），名稱寫在站點右側或下方。

// ── A：場所 ───────────────────────────────────────────
// 先回答「東西在哪裡」：手機在左、Robot 在下、聽眾與第二位歌手在右，主機居中。
// 聲音沿中間一列由左往右流；時間測量在聲音之上；指令與狀態在最上列。
export const place = {
  id: 'place',
  name: 'A　場所',
  desktop: {
    w: 1420, h: 900, labels: 'below',
    regions: [
      { venue: 'phone', x: 24, y: 40, w: 272, h: 660 },
      { venue: 'host', x: 336, y: 24, w: 840, h: 690 },
      { venue: 'robot', x: 336, y: 748, w: 500, h: 136 },
      { venue: 'listen', x: 1210, y: 330, w: 186, h: 150 },
      { venue: 'duet', x: 1210, y: 520, w: 186, h: 160 },
    ],
    nodes: {
      'ph-ui': [160, 130], 'ph-song': [92, 320], 'ph-probe': [228, 320], 'ph-capture': [160, 480],
      'h-song': [430, 118], 'h-room': [700, 118], 'h-status': [1010, 118],
      'h-timing': [560, 300], 'h-authority': [810, 300],
      'h-ingress': [430, 480], 'h-mixer': [660, 480], 'h-dsp': [880, 480], 'h-listen-out': [1080, 400], 'h-take': [1080, 540],
      'h-backing': [560, 630], 'h-choir': [880, 630],
      'r-player': [420, 812], 'r-bridge': [690, 812],
      'l-listen': [1303, 400], 'b-page': [1303, 600],
    },
    routes: {
      'h-status>ph-ui': { y: 12 }, 'h-song>r-player': { x: 316 }, 'h-room>h-take': { x: 1150 },
    },
    bends: {
      'h-status>ph-ui': -92, 'ph-ui>h-room': -46, 'h-song>r-player': -82, 'r-player>h-timing': 40,
      'h-room>h-take': 0, 'h-mixer>h-status': -20, 'h-take>h-status': 40,
    },
  },
  mobile: {
    w: 600, h: 1560, labels: 'below',
    regions: [
      { venue: 'phone', x: 12, y: 30, w: 576, h: 320 },
      { venue: 'host', x: 12, y: 380, w: 576, h: 860 },
      { venue: 'robot', x: 12, y: 1270, w: 282, h: 270 },
      { venue: 'listen', x: 306, y: 1270, w: 282, h: 125 },
      { venue: 'duet', x: 306, y: 1415, w: 282, h: 125 },
    ],
    nodes: {
      'ph-ui': [150, 110], 'ph-song': [450, 110], 'ph-probe': [150, 250], 'ph-capture': [450, 250],
      'h-song': [150, 450], 'h-ingress': [450, 450],
      'h-backing': [150, 590], 'h-mixer': [450, 590],
      'h-timing': [150, 730], 'h-dsp': [450, 730],
      'h-authority': [150, 870], 'h-listen-out': [450, 870],
      'h-choir': [150, 1010], 'h-take': [450, 1010],
      'h-room': [150, 1150], 'h-status': [450, 1150],
      'r-player': [150, 1340], 'r-bridge': [150, 1470],
      'l-listen': [450, 1330], 'b-page': [450, 1475],
    },
    routes: {
      'h-song>r-player': { x: 18 }, 'r-player>h-timing': { x: 30 }, 'r-bridge>h-backing': { x: 42 },
      'h-room>h-song': { x: 54 }, 'ph-ui>h-room': { x: 66 }, 'h-timing>ph-probe': { x: 300 },
      'h-status>ph-ui': { x: 588 }, 'h-mixer>h-status': { x: 576 }, 'h-dsp>h-take': { x: 564 }, 'h-listen-out>l-listen': { x: 552 },
    },
    bends: {
      'h-dsp>h-take': 120, 'h-listen-out>l-listen': 130, 'h-song>r-player': -125, 'r-player>h-timing': -105,
      'r-bridge>h-backing': -80, 'h-status>ph-ui': -60, 'h-room>h-take': 0, 'h-room>h-song': -110,
      'ph-ui>h-room': -130, 'h-take>h-status': 0, 'h-mixer>h-status': 125, 'h-ingress>h-timing': 0,
    },
  },
};

// ── B：四條流 ─────────────────────────────────────────
// 先回答「有哪幾種東西在流」：四條泳道各一種流，元件依處理順序排成直欄，
// 同一個元件在每條泳道都有一個站點；直欄頂端寫名稱，底下標出它在哪個場所。
const laneOrder = ['ph-ui', 'ph-song', 'ph-probe', 'ph-capture', 'b-page', 'r-player', 'r-bridge',
  'h-room', 'h-song', 'h-ingress', 'h-backing', 'h-choir', 'h-timing', 'h-authority', 'h-mixer', 'h-dsp', 'h-status', 'h-listen-out', 'h-take', 'l-listen'];
export const lanes = {
  id: 'lanes',
  name: 'B　四條流',
  order: laneOrder,
  desktop: { w: 1420, h: 760, lanes: { audio: 250, time: 400, command: 540, status: 670 }, x0: 150, x1: 1390, header: 60 },
  mobile: { w: 600, h: 1500, portrait: true, lanes: { audio: 170, time: 300, command: 420, status: 530 }, y0: 120, y1: 1460 },
};

// ── C：聲音的旅程 ──────────────────────────────────────
// 先回答「聲音怎麼走」：人聲與伴奏兩條路在中間會合、混好、送出與錄下。
// 時間證據在主幹上方往下指；指令與狀態在最上一層；場所用底下的細括號標出。
export const journey = {
  id: 'journey',
  name: 'C　聲音的旅程',
  desktop: {
    w: 1420, h: 820,
    bands: [{ y: 70, label: '指令與狀態' }, { y: 250, label: '時間證據' }, { y: 450, label: '聲音' }],
    nodes: {
      'ph-ui': [80, 110], 'h-room': [330, 110], 'h-song': [560, 110], 'h-status': [1000, 110],
      'ph-song': [80, 290], 'ph-probe': [240, 290], 'h-timing': [600, 290], 'h-authority': [800, 290],
      'ph-capture': [80, 470], 'h-ingress': [330, 470], 'h-mixer': [800, 470], 'h-dsp': [1000, 470], 'h-listen-out': [1180, 410], 'l-listen': [1330, 410], 'h-take': [1180, 560],
      'r-player': [330, 650], 'r-bridge': [480, 650], 'h-backing': [600, 600],
      'b-page': [600, 760], 'h-choir': [800, 700],
    },
    venueSpans: [
      { venue: 'phone', x0: 60, x1: 290, y: 800 },
      { venue: 'host', x0: 320, x1: 1220, y: 800 },
    ],
  },
  mobile: {
    w: 600, h: 1440, portrait: true,
    nodes: {
      'ph-capture': [300, 80], 'ph-song': [60, 40], 'ph-probe': [60, 150], 'ph-ui': [460, 40],
      'h-ingress': [300, 240], 'r-player': [60, 330], 'r-bridge': [60, 430], 'h-backing': [60, 540],
      'h-timing': [460, 400], 'h-authority': [460, 520],
      'h-mixer': [300, 640], 'b-page': [60, 700], 'h-choir': [60, 800],
      'h-dsp': [300, 860], 'h-room': [460, 760], 'h-song': [460, 880], 'h-status': [460, 1000],
      'h-listen-out': [300, 1060], 'h-take': [60, 1120], 'l-listen': [300, 1240],
    },
    venueSpans: [],
  },
};

export const LAYOUTS = { place, lanes, journey };

// ── 主線：預設畫面 ──────────────────────────────────────
// 只畫「一次錄音」走過的七站（編號＝主線的站號），加上兩台播放器、伴奏與聽眾。
// 每條線用轉折點描出；第一點與最後一點是兩端站點的中心。label：線名放在第幾段（預設最長段）。
// 站點名稱位置：below、above、right、br（右下，靠左對齊）。
const MAIN_NODES = ['ph-song', 'ph-capture', 'r-player', 'r-bridge', 'h-ingress', 'h-timing', 'h-authority', 'h-mixer', 'h-dsp', 'h-take', 'l-listen'];
export const mainline = {
  id: 'main',
  ids: MAIN_NODES,
  numbers: { 'ph-capture': 1, 'h-ingress': 2, 'h-timing': 3, 'h-authority': 4, 'h-mixer': 5, 'h-dsp': 6, 'h-take': 7 },
  // 主線上的名稱用站名，說明只留一行
  names: {
    'ph-song': ['歌手的 YouTube', '歌手跟著它唱'], 'ph-capture': ['收音', '麥克風切成小封包'],
    'r-player': ['Robot 的播放器', '同一首歌'], 'r-bridge': ['錄下伴奏', '不經喇叭直接接出'],
    'h-ingress': ['傳輸', '排好、補漏、解壓'], 'h-timing': ['測量', '人聲晚了多少'], 'h-authority': ['採用', '決定用哪個結果'],
    'h-mixer': ['對齊', '把人聲往前讀'], 'h-dsp': ['混音', '加在一起'], 'h-take': ['錄音', '錄下同一份'], 'l-listen': ['聽眾', '每人一條'],
  },
  edges: [
    { from: 'ph-song', to: 'ph-capture', flow: 'time', air: true, label: '歌手聽著唱' },
    { from: 'ph-capture', to: 'h-ingress', flow: 'audio', role: 'voice', label: '人聲' },
    { from: 'h-ingress', to: 'h-mixer', flow: 'audio', role: 'voice', label: '人聲' },
    { from: 'r-player', to: 'r-bridge', flow: 'audio', role: 'backing', label: '' },
    { from: 'r-bridge', to: 'h-mixer', flow: 'audio', role: 'backing', label: '伴奏' },
    { from: 'h-ingress', to: 'h-timing', flow: 'time', label: '人聲樣本' },
    { from: 'r-bridge', to: 'h-timing', flow: 'time', label: '伴奏樣本' },
    { from: 'h-timing', to: 'h-authority', flow: 'time', label: '量到的差' },
    { from: 'h-authority', to: 'h-mixer', flow: 'time', label: '採用的延遲' },
    { from: 'h-mixer', to: 'h-dsp', flow: 'audio', role: 'both', label: '對齊後' },
    { from: 'h-dsp', to: 'h-take', flow: 'audio', role: 'output', label: '同一份' },
    { from: 'h-dsp', to: 'l-listen', flow: 'audio', role: 'output', label: '送給聽眾' },
  ],
  desktop: {
    w: 1420, h: 720,
    regions: [
      { venue: 'robot', x: 304, y: 24, w: 560, h: 136 },
      { venue: 'phone', x: 24, y: 190, w: 250, h: 510 },
      { venue: 'host', x: 304, y: 190, w: 962, h: 510 },
      { venue: 'listen', x: 1290, y: 450, w: 116, h: 190 },
    ],
    nodes: {
      'r-player': [420, 124, 'above'], 'r-bridge': [640, 124, 'above'],
      'ph-capture': [150, 380, 'above'], 'ph-song': [150, 590, 'below'],
      'h-ingress': [430, 380, 'above'], 'h-timing': [640, 590, 'below'], 'h-authority': [810, 590, 'below'],
      'h-mixer': [810, 380, 'br'], 'h-dsp': [1010, 380, 'above'], 'h-take': [1180, 380, 'above'], 'l-listen': [1348, 560, 'below'],
    },
    paths: {
      'ph-song>ph-capture': { label: 'right' },
      'h-ingress>h-mixer': {},
      'r-bridge>h-mixer': { via: [[810, 124]], label: 1 },
      'h-ingress>h-timing': { via: [[430, 590]], label: 0 },
      'r-bridge>h-timing': { label: 'right', at: 0.62 },
      'h-authority>h-mixer': { label: 'left' },
      'h-dsp>l-listen': { via: [[1010, 560]], label: 1 },
    },
  },
  mobile: {
    w: 600, h: 1330, labelsRight: true,
    regions: [
      { venue: 'robot', x: 12, y: 20, w: 282, h: 290 },
      { venue: 'phone', x: 306, y: 20, w: 282, h: 290 },
      { venue: 'host', x: 12, y: 340, w: 576, h: 820, labelEnd: true },
      { venue: 'listen', x: 12, y: 1190, w: 576, h: 120 },
    ],
    nodes: {
      'r-player': [60, 110, 'right'], 'r-bridge': [60, 240, 'right'],
      'ph-song': [350, 110, 'right'], 'ph-capture': [350, 240, 'right'],
      'h-ingress': [350, 430, 'right'], 'h-timing': [350, 560, 'right'], 'h-authority': [350, 690, 'right'],
      'h-mixer': [350, 820, 'right'], 'h-dsp': [350, 950, 'right'], 'h-take': [350, 1080, 'right'], 'l-listen': [350, 1250, 'right'],
    },
    paths: {
      'h-ingress>h-mixer': { via: [[300, 475], [300, 775]] },
      'r-bridge>h-mixer': { via: [[60, 820]] },
      'r-bridge>h-timing': { via: [[84, 560]], start: [84, 240] },
      'h-dsp>l-listen': { via: [[300, 995], [300, 1205]] },
    },
  },
};
