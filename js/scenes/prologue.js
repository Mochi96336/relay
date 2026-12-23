// 序幕：兩個播放器。四幕共用同一組物件：兩台裝置、兩條歌、人聲、「此刻」線、這一拍。
import { el, g, set, bracket } from '../lib/svg.js';
import { lerp, step, clamp } from '../lib/motion.js';
import { Strip, Beats, HeroBox, label, setLabel, phoneGlyph, robotGlyph, moveGlyph, HERO_T, BEAT } from './common.js';

const PLAYER_DELTA = 0.08;  // 教學數值：Robot 比手機快 80 ms（archive numeric_examples B09）
const PATH = 0.11;          // 教學數值：人聲的路比伴奏的路多 110 ms（加上播放器差 80 ms ＝ 190 ms，和「測量」站一致）

export function create(svg, { L, replay, fs }) {
  const { W, H, portrait } = L;
  const v = replay.visual;
  const root = g({}); svg.append(root);
  const beatsLayer = g({}); root.append(beatsLayer);
  const phoneBeats = new Beats(beatsLayer); const robotBeats = new Beats(beatsLayer); const voiceBeats = new Beats(beatsLayer);
  const phoneSong = new Strip(root, v.song, { cls: 'f-backing', outline: true });
  const robotSong = new Strip(root, v.song, { cls: 'f-backing' });
  const voice = new Strip(root, v.voice, { cls: 'f-voice' });
  const hero = new HeroBox(root);
  const nowLine = el('line', { class: 's-ink2 dash-expected', 'stroke-width': 1.2 }); root.append(nowLine);
  const nowLbl = label(root, 0, 0, '此刻', { size: fs(13), cls: 'lbl', anchor: 'middle' });
  const heads = [el('line', { class: 's-ink', 'stroke-width': 2 }), el('line', { class: 's-ink', 'stroke-width': 2 })]; root.append(...heads);
  const phone = phoneGlyph(root, 0, 0, portrait ? 1.1 : 1);
  const robot = robotGlyph(root, 0, 0, portrait ? 1.1 : 1);
  const lblPhone = label(root, 0, 0, '歌手的手機', { size: fs(14), anchor: 'middle' });
  const lblRobot = label(root, 0, 0, 'Robot', { size: fs(14), anchor: 'middle' });
  const sPhone = label(root, 0, 0, portrait ? '手機上的歌' : '手機上的歌：歌手耳機裡那一份', { size: fs(13), cls: 'lbl-muted' });
  const sRobot = label(root, 0, 0, portrait ? 'Robot 上的歌（伴奏）' : 'Robot 上的歌：錄下來當伴奏', { size: fs(13), cls: 'lbl-muted' });
  const sVoice = label(root, 0, 0, '人聲', { size: fs(13), cls: 'lbl-muted' });
  const br = el('path', { class: 's-ink', fill: 'none', 'stroke-width': 1.4 }); root.append(br);
  const brLbl = label(root, 0, 0, '', { size: fs(14), cls: 'lbl-strong', anchor: 'middle', halo: true });
  const brSub = label(root, 0, 0, '', { size: fs(12), cls: 'lbl-muted', anchor: 'middle', halo: true });

  // 版面
  const P = portrait
    ? { dev: [[300, 66], [300, 296]], side: [[24, 170, 552, 64], [24, 400, 552, 64]], x: 24, w: 552, yPhone: 160, yRobot: 350, yVoice1: 250, yVoice2: 500, h: 62, vh: 54, half: 1.3 }
    : { dev: [[250, 58], [750, 58]], side: [[60, 150, 380, 74], [560, 150, 380, 74]], x: 70, w: 860, yPhone: 130, yRobot: 300, yVoice1: 214, yVoice2: 440, h: 70, vh: 58, half: 1.6 };

  function update(i, p) {
    const t = i + p;                                   // 站內時間：0–4
    const songNow = 1.0 + 0.55 * clamp(t, 0, 3) + 0.08 * clamp(t - 3, 0, 1);
    const robotNow = songNow + PLAYER_DELTA;
    const stack = step(t, 1.0, 1.55);                  // p2：兩條歌疊起來
    const voiceIn = step(t, 2.05, 2.45);               // p3：人聲出現
    const project = step(t, 3.05, 3.6);                // p4：人聲投影到 Robot 下
    const gap = step(t, 3.55, 3.85);

    // 裝置：p1 在上方，p2 起退到兩條歌的左邊當標記
    const [d1, d2] = P.dev;
    const devA = portrait ? [lerp(d1[0], 34, stack), lerp(d1[1], P.yPhone - 36, stack)] : [lerp(d1[0], 30, stack), lerp(d1[1], P.yPhone + P.h / 2, stack)];
    const devB = portrait ? [lerp(d2[0], 34, stack), lerp(d2[1], P.yRobot - 36, stack)] : [lerp(d2[0], 30, stack), lerp(d2[1], P.yRobot + P.h / 2, stack)];
    const gs = lerp(1, 0.6, stack);
    moveGlyph(phone, devA[0], devA[1], gs, portrait ? 1 - stack : 1); moveGlyph(robot, devB[0], devB[1], gs, portrait ? 1 - stack : 1);
    setLabel(lblPhone, d1[0], d1[1] + 50 * (portrait ? 1.2 : 1)); lblPhone.style.opacity = clamp(1 - stack * 3);
    setLabel(lblRobot, d2[0], d2[1] + 50 * (portrait ? 1.2 : 1)); lblRobot.style.opacity = clamp(1 - stack * 3);

    // 兩條歌：從並排 → 疊成兩列，同一把「房間時間」尺
    const [a, b] = P.side;
    const full = { x: portrait ? P.x : P.x, w: P.w };
    const rectA = [lerp(a[0], full.x, stack), lerp(a[1], P.yPhone, stack), lerp(a[2], full.w, stack), lerp(a[3], P.h, stack)];
    const rectB = [lerp(b[0], full.x, stack), lerp(b[1], P.yRobot, stack), lerp(b[2], full.w, stack), lerp(b[3], P.h, stack)];
    const half = lerp(1.1, P.half, stack);
    phoneSong.draw(songNow - half, songNow + half, ...rectA);
    robotSong.draw(robotNow - half, robotNow + half, ...rectB);
    phoneBeats.draw(songNow - half, songNow + half, rectA[0], rectA[1] - 6, rectA[2], rectA[3] + 12, { opacity: stack });
    robotBeats.draw(robotNow - half, robotNow + half, rectB[0], rectB[1] - 6, rectB[2], rectB[3] + 12, { opacity: stack });
    setLabel(sPhone, rectA[0], rectA[1] - 12); sPhone.style.opacity = 0.75 + 0.25 * stack;
    setLabel(sRobot, rectB[0], rectB[1] - 12); sRobot.style.opacity = 0.75 + 0.25 * stack;

    // 播放頭：p1 各自在中間；p2 起合成一條「此刻」
    const cxA = rectA[0] + rectA[2] / 2; const cxB = rectB[0] + rectB[2] / 2;
    set(heads[0], { x1: cxA, x2: cxA, y1: rectA[1] - 4, y2: rectA[1] + rectA[3] + 4 }); heads[0].style.opacity = 1 - stack;
    set(heads[1], { x1: cxB, x2: cxB, y1: rectB[1] - 4, y2: rectB[1] + rectB[3] + 4 }); heads[1].style.opacity = 1 - stack;
    const cx = full.x + full.w / 2;
    const yBottom = lerp(P.yRobot + P.h, P.yVoice2 + P.vh, project);
    set(nowLine, { x1: cx, x2: cx, y1: P.yPhone - 22, y2: yBottom + 8 }); nowLine.style.opacity = stack;
    setLabel(nowLbl, cx, P.yPhone - 28); nowLbl.style.opacity = stack;

    // 人聲：p3 在手機那一列下面，跟手機的拍子對齊；p4 投影到 Robot 那一列下面，晚了 PATH
    const pps = full.w / (2 * P.half);
    const vy = lerp(P.yVoice1, P.yVoice2, project);
    const shift = PATH * project;
    const vNow = songNow - shift;
    voice.draw(vNow - P.half, vNow + P.half, full.x, vy, full.w, P.vh * voiceIn);
    voice.opacity = voiceIn;
    voiceBeats.draw(vNow - P.half, vNow + P.half, full.x, vy - 4, full.w, P.vh + 8, { opacity: voiceIn * (1 - project) * 0.9 });
    setLabel(sVoice, full.x, vy - 10); sVoice.style.opacity = voiceIn;
    const hx = full.x + (HERO_T - (vNow - P.half)) * pps;
    hero.place(hx, vy - 4, BEAT * pps, P.vh + 8, { size: fs(12), show: voiceIn, below: true });

    // 括號：p2 量播放器差；p4 量總差
    const beatX = (now, base) => full.x + (HERO_T - (now - P.half)) * pps + base;
    const xPhoneBeat = beatX(songNow, 0); const xRobotBeat = beatX(robotNow, 0);
    if (t < 3) {
      const show = step(t, 1.45, 1.8) * (1 - step(t, 1.94, 2.06));   // 人聲進來前收掉，不壓在人聲上
      const y = P.yRobot - (portrait ? 34 : 30);
      set(br, { d: bracket(xRobotBeat, xPhoneBeat, y, 1, 6) }); br.style.opacity = show;
      setLabel(brLbl, (xRobotBeat + xPhoneBeat) / 2, y - 8, '播放器差 80 ms'); brLbl.style.opacity = show;
      setLabel(brSub, (xRobotBeat + xPhoneBeat) / 2, y - 8 - fs(17), '同一拍，Robot 早到'); brSub.style.opacity = show;
    } else {
      const y = P.yVoice2 - (portrait ? 40 : 34);
      const x2 = hx;
      set(br, { d: bracket(xRobotBeat, lerp(xRobotBeat, x2, gap), y, 1, 6) }); br.style.opacity = gap;
      setLabel(brLbl, (xRobotBeat + x2) / 2 + (portrait ? 40 : 0), y - 8, '差多少？'); brLbl.style.opacity = gap;
      setLabel(brSub, (xRobotBeat + x2) / 2 + (portrait ? 40 : 0), y - 8 - fs(17), '播放器差＋人聲在路上'); brSub.style.opacity = gap;
    }
  }
  return { update };
}
