// The Room Mic as one line: free, starting, live, draining, stopped.
//
// Drawn at the band's own size, never stretched: a slot every 9 px and a
// ripple wavelength in pixels, so a note looks the same on a phone and on a
// computer, and a wider band shows more of the past (20 slots on a phone).
//
// Motion: fixed slots whose heights ease to each new
// sample, so the band's shape flows outward while the pitch ripples, anchored
// at the centre, stand still and only stretch or tighten with the note. Two
// motions with two causes; carrying the ripples along with the band moved
// everything at one speed and looked like a conveyor belt.
//
// Each of these was checked on real takes:
// - Height is the voice above the room: a floor that falls fast and rises slow
//   sits on the speaker bleed, so the band breathes with the phrasing.
// - The centre is never a notch: a ripple crest sits there (cosine, where the
//   page's sine put the centre between two crests), and a fading sound caps
//   the first slot instead of cutting a V into it.
// - Ripple height follows its wavelength (one steepness for every note, so a
//   low note is a slow swell and a high note a fine texture), capped by the
//   band's own height so a quiet voice never ripples more than it sounds.
// - The singer sees their own voice at once. The holder's phone draws its own
//   capture analysis; the room's copy, a control round trip later (~310 ms in
//   Taiwan), only confirms the room is receiving. If it stops, the band flows
//   out as if the voice had, even while this phone still hears itself.
// - A held note keeps more of its height: the floor does not rise under a clear
//   sung note (pitched, 12 dB over the floor). On real takes a 2 s note loses
//   1.4–2.2 dB instead of 3.4–4.3; the band rests on the line a little less.
// - When the song starts (plays, changes, or jumps), the floor relearns within a
//   second: a Mic opened before the music measured a quiet room, and the
//   floor's slow climb drew a whole intro's bleed as voice (5.7–10 s on real
//   takes; 0.2 s with the relearn).
// - A single sample an octave off (a pitch detector slip) keeps the note it
//   interrupted; a second one in a row is a real leap and is taken.
// - A new singer flows in while the last one flows out, instead of a wipe.
// - The Mic's life is drawn: light spreads from the centre when a Mic is taken,
//   the last phrase flows out when it is put down, it stops at once when it is
//   interrupted.
import {
  MIC_PRESENCE_BAND_COUNT,
  MIC_PRESENCE_MAX_F0_HZ,
  MIC_PRESENCE_MIN_F0_HZ,
  pitchLobeCount,
  pitchTextureStrength,
} from './mic-presence-model.js';

const meter = document.querySelector('#mic-input-meter');
const svg = meter?.querySelector('svg') ?? null;
const wave = meter?.querySelector('.voice-presence-wave') ?? null;

if (meter && wave) {
  // Geometry, in pixels; measured from the band (index.html's 320 × 56 until then).
  const PX_PER_SLOT = 9;
  const AMPLITUDE_SHARE = 22 / 56; // of the band's height, each side of the line
  // A note's ripple count across this many pixels (a phone's half band).
  const RIPPLE_REFERENCE_PX = 175;
  let width = 320;
  let height = 56;
  let centerX = width / 2;
  let centerY = height / 2;
  let maxAmplitude = height * AMPLITUDE_SHARE;
  let slotCount = 20;
  const SLOT_MS = 80;
  const DRAIN_SLOTS = 20; // putting the Mic down takes at most 1.6 s
  const POINTS_PER_SLOT = 8;
  const EASE_MS = 70;
  // Floor: falls half way to a quieter level every sample, rises 1%.
  const FLOOR_FALL = 0.5;
  const FLOOR_RISE = 0.01;
  const VOICE_MARGIN_DB = 3;
  const FLOOR_HOLD_DB = 12;
  // After the song starts: the floor climbs this fast, for this long.
  const RELEARN_RISE = 0.3;
  const RELEARN_MS = 1000;
  // A reported song position this far from where it should be is a jump.
  const SONG_JUMP_S = 3;
  const VOICE_RANGE_DB = 18;
  // Ripple height: steepness × wavelength (2π·0.08 ≈ 0.5 slope at the crest
  // flanks), at most this share of the band's height there.
  const RIPPLE_STEEPNESS = 0.08;
  const RIPPLE_SHARE = 0.35;
  // Life.
  const IGNITE_MS = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 1 : 420;
  const STARTING_TIMEOUT_MS = 4000;
  const STALE_MS = 320;
  // The room's copy of this phone's own voice: the first is allowed this long
  // to arrive after the Mic goes live, and then may lapse for this long.
  const ROOM_FIRST_MS = 1500;
  const ROOM_LAPSE_MS = 900;

  // The lit baseline: the Mic is taken, whether or not a sound has arrived.
  const lit = svg ? document.createElementNS('http://www.w3.org/2000/svg', 'path') : null;
  if (lit) {
    lit.setAttribute('class', 'voice-presence-lit');
    svg.insertBefore(lit, wave);
  }

  const empty = () => ({ level: 0, density: 0, strength: 0 });
  let slots = Array.from({ length: slotCount }, empty); // oldest first; the last slotCount are drawn
  let sourceKey = null;
  let floorDb = null; // set by a voice's first sample
  let drawn = null;
  let lastFrameAt = null;
  let staleTimer = null;
  let startingTimer = null;
  let drainTimer = null;
  let frame = null;
  let ignitedAt = null;
  let igniteFrom = 0; // the light starts this wide: Take Mic's label, when it was on screen
  let dousedAt = null; // put down: the light withdraws to the centre
  let labelReach = 0; // half of Take Mic's label and its gaps (measured below)
  let authority = { fresh: false, live: false, ownerId: null };
  let liveAt = null;
  let relearnUntil = null;
  let song = null; // { moving, videoId, position, at, rate }
  let roomAt = null; // last room copy of this phone's own voice
  let local = null; // this window's local capture, folded into one slot
  let localPushedAt = null;
  let lastF0 = null;
  let octaveHeld = false;

  const animationFrame = window.requestAnimationFrame?.bind(window) ?? null;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const now = () => performance.now();

  const takeLineShown = () => (document.querySelector?.('#start-publisher')?.getClientRects?.().length ?? 0) > 0;

  function setPhase(name) {
    const before = meter.dataset.phase;
    if (before === name) return;
    meter.dataset.phase = name;
    if (document.body?.dataset) document.body.dataset.micLine = name;
    if (name === 'starting' || name === 'live') {
      if (ignitedAt === null) {
        ignitedAt = now();
        // From the free line, the label becomes the light: it starts as wide
        // as the label and its gaps, so the line never has a hole in it. If
        // Take Mic had already gone (taken elsewhere, heard first by the
        // buttons), the band's dim line was there instead: from the centre.
        const label = before === 'free' && takeLineShown();
        igniteFrom = label ? Math.min(labelReach, centerX) : 0;
      }
      dousedAt = null;
    } else {
      // Put down, the light withdraws the way it came (an interrupted Mic
      // stops at once).
      dousedAt = name === 'draining' && ignitedAt !== null ? now() : null;
      ignitedAt = null;
    }
    const self = authority.ownerId !== null && authority.ownerId === window.relayParticipantId;
    meter.dataset.owner = name === 'free' ? '' : self || name === 'starting' && authority.ownerId === null ? 'self' : 'room';
    schedule();
  }

  function resetVoice(nextSource = null, { keepSlots = false } = {}) {
    if (!keepSlots) slots = Array.from({ length: slotCount }, empty);
    sourceKey = nextSource;
    floorDb = null;
    lastF0 = null;
    octaveHeld = false;
  }

  const ownVoice = () => authority.live && authority.ownerId !== null && authority.ownerId === window.relayParticipantId;

  /** An octave jump that lasts one sample is the detector, not the singer. */
  function steadyPitch(f0Hz) {
    if (f0Hz === null) { lastF0 = null; octaveHeld = false; return null; }
    if (lastF0 !== null && !octaveHeld) {
      const semitones = Math.abs(12 * Math.log2(f0Hz / lastF0));
      if (Math.abs(semitones - 12) <= 1.5) { octaveHeld = true; return lastF0; }
    }
    octaveHeld = false;
    lastF0 = f0Hz;
    return f0Hz;
  }

  function push(slice) {
    slots = [...slots.slice(1), slice];
    schedule();
  }

  function append(source, rmsDbfs, rawF0Hz, confidence) {
    // A new voice keeps what is on screen: the last singer flows out as the
    // new one flows in.
    if (source !== sourceKey) resetVoice(source, { keepSlots: true });
    const f0Hz = steadyPitch(rawF0Hz);
    const strength = pitchTextureStrength(f0Hz, confidence);
    if (floorDb === null) floorDb = rmsDbfs;
    const rising = rmsDbfs >= floorDb;
    // A clear sung note (pitched and well above the floor) holds the floor, so
    // a long note keeps its height. Not every pitched sample: the song from
    // the speakers is pitched too, and the floor must still climb onto it.
    const relearning = relearnUntil !== null && now() < relearnUntil;
    const holding = !relearning && rising && strength > 0 && rmsDbfs - floorDb >= FLOOR_HOLD_DB;
    if (!holding) floorDb += (rmsDbfs - floorDb) * (rising ? (relearning ? RELEARN_RISE : FLOOR_RISE) : FLOOR_FALL);
    const level = Math.pow(clamp((rmsDbfs - floorDb - VOICE_MARGIN_DB) / VOICE_RANGE_DB, 0, 1), 0.72);
    push({ level, density: strength > 0 ? pitchLobeCount(f0Hz) : 0, strength });

    clearTimeout(staleTimer);
    staleTimer = setTimeout(() => {
      staleTimer = null;
      if (sourceKey === source) resetVoice();
      schedule();
    }, STALE_MS);
  }

  /** Heights for one half, from the centre (newest) out to the edge (oldest). */
  function half(sign) {
    const out = [];
    const last = slotCount - 1;
    const first = slots.length - 1;
    const dx = centerX / (last * POINTS_PER_SLOT); // one point to the next
    let phase = 0;
    for (let index = 0; index <= last; index += 1) {
      const here = slots[first - index];
      const next = index < last ? slots[first - index - 1] : here;
      const steps = index < last ? POINTS_PER_SLOT : 1;
      for (let step = 0; step < steps; step += 1) {
        const u = step / POINTS_PER_SLOT;
        // The centre is the source: while a sound is fading, the newest slot
        // is quieter than the one before it, and mirroring both halves cut a
        // V-notch into the centre (42–47% of frames on real takes). The first
        // slot starts no lower than the second, so the source is a cap.
        const from = index === 0 ? Math.max(here.level, next.level) : here.level;
        const level = from + (next.level - from) * u;
        // A slot without pitch keeps its neighbour's density so the ripple
        // fades out in place instead of snapping its spacing.
        const hd = here.density || next.density;
        const nd = next.density || here.density;
        const density = hd + (nd - hd) * u;
        const strength = here.strength + (next.strength - here.strength) * u;
        const body = Math.pow(level, 1.15) * maxAmplitude;
        const wavelength = density > 0 ? RIPPLE_REFERENCE_PX / density : 0;
        const ripple = density > 0
          ? strength * Math.min(RIPPLE_STEEPNESS * wavelength, RIPPLE_SHARE * body) * Math.cos(phase)
          : 0;
        out.push({
          x: centerX + sign * ((index + u) / last) * centerX,
          amplitude: clamp(body + ripple, 0, centerY - 1),
        });
        phase += density > 0 ? (2 * Math.PI * dx) / wavelength : 0;
      }
    }
    return out;
  }

  // Slots are replaced, never changed in place, so the same slots at the same
  // size give the same wave: the frames easing between two 80 ms slots reuse
  // it instead of rebuilding it every frame.
  let goalCache = null;
  let goalFor = null;
  function targets() {
    if (goalCache && goalFor.slots === slots && goalFor.width === width && goalFor.height === height) return goalCache;
    goalCache = [...half(-1).reverse(), ...half(1).slice(1)];
    goalFor = { slots, width, height };
    return goalCache;
  }

  function smooth(points) {
    let d = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
    for (let index = 1; index < points.length; index += 1) {
      const p = points[index - 1];
      const q = points[index];
      d += ` Q ${p.x.toFixed(2)} ${p.y.toFixed(2)} ${((p.x + q.x) / 2).toFixed(2)} ${((p.y + q.y) / 2).toFixed(2)}`;
    }
    const last = points[points.length - 1];
    return `${d} L ${last.x.toFixed(2)} ${last.y.toFixed(2)}`;
  }

  function draw(at) {
    frame = null;
    const goal = targets();
    if (!drawn || drawn.length !== goal.length) drawn = goal.map((p) => ({ ...p, amplitude: 0 }));
    const elapsed = lastFrameAt === null ? 16 : Math.min(100, at - lastFrameAt);
    lastFrameAt = at;
    const blend = animationFrame ? 1 - Math.exp(-elapsed / EASE_MS) : 1;
    let easing = false;
    drawn = drawn.map((point, index) => {
      const target = goal[index];
      const amplitude = point.amplitude + (target.amplitude - point.amplitude) * blend;
      if (Math.abs(target.amplitude - amplitude) > 0.05) { easing = true; return { x: target.x, amplitude }; }
      return target;
    });

    // The wave is drawn only where there is sound. Its outline along a flat
    // stretch was a second line over the light: put down, the room's line
    // (brighter once the Mic is free) hid the light withdrawing.
    const runs = [];
    drawn.forEach((point, index) => {
      if (point.amplitude <= 0.05) return;
      const run = runs[runs.length - 1];
      if (run && index <= run.end + 2) run.end = index;
      else runs.push({ start: index, end: index });
    });
    wave.setAttribute('d', runs.map(({ start, end }) => {
      const run = drawn.slice(Math.max(0, start - 1), end + 2);
      const upper = run.map((p) => ({ x: p.x, y: centerY - p.amplitude }));
      const lower = run.map((p) => ({ x: p.x, y: centerY + p.amplitude })).reverse();
      return `${smooth(upper)} L ${lower[0].x} ${lower[0].y} ${smooth(lower).replace(/^M [^Q]+/, '')} Z`;
    }).join(' '));

    // Without animation frames there is no light-up to show: draw it lit
    // (and put out at once).
    const lighting = ignitedAt === null ? 0 : animationFrame ? clamp((now() - ignitedAt) / IGNITE_MS, 0, 1) : 1;
    const dousing = dousedAt === null ? 1 : animationFrame ? clamp((now() - dousedAt) / IGNITE_MS, 0, 1) : 1;
    const reach = ignitedAt !== null
      ? igniteFrom + (1 - Math.pow(1 - lighting, 3)) * (centerX - igniteFrom)
      : (1 - (dousing < 0.5 ? 4 * dousing ** 3 : 1 - (2 - 2 * dousing) ** 3 / 2)) * centerX;
    lit?.setAttribute('d', reach > 0.05 ? `M ${(centerX - reach).toFixed(2)} ${centerY} L ${(centerX + reach).toFixed(2)} ${centerY}` : '');

    if (animationFrame && (easing || (lighting > 0 && lighting < 1) || dousing < 1)) schedule();
    else lastFrameAt = null;
  }

  function schedule() {
    if (frame !== null) return;
    if (!animationFrame) { draw(now()); return; }
    frame = animationFrame(draw);
  }

  /**
   * Put down: silence enters at the centre one slot at a time, for at most a
   * phone's band (DRAIN_SLOTS). A wider band holds more of the past than that
   * can flow out, so what is on screen fades as it flows; a band already quiet
   * ends at once. Taking the Mic waits for this, so it never takes longer on a
   * computer (a whole screen used to flow out slot by slot: 11 s at 2560 px).
   */
  function drain(thenFree = true) {
    clearTimeout(staleTimer);
    clearInterval(drainTimer);
    let tick = 0;
    const left = (at) => 1 - (at / DRAIN_SLOTS) ** 2;
    drainTimer = setInterval(() => {
      tick += 1;
      const keep = left(tick) / left(tick - 1);
      slots = slots.map((slot) => ({ ...slot, level: slot.level * keep }));
      push(empty());
      // Never before the light has withdrawn: Take Mic then opens on a dim
      // line, the same line it is drawn on.
      const quiet = slots.every((slot) => slot.level < 0.005)
        && (drawn === null || drawn.every((point) => point.amplitude <= 0.05))
        && tick * SLOT_MS >= IGNITE_MS;
      if (tick < DRAIN_SLOTS && !quiet) return;
      clearInterval(drainTimer);
      drainTimer = null;
      resetVoice();
      if (thenFree) setPhase('free');
    }, SLOT_MS);
  }

  /** This phone's own voice, while the room confirms it is receiving. */
  function roomConfirms(at) {
    if (roomAt === null) return liveAt !== null && at - liveAt < ROOM_FIRST_MS;
    return at - roomAt < ROOM_LAPSE_MS;
  }

  function takeLocal(detail) {
    if (!ownVoice() || detail?.active !== true) return;
    const generation = Number(detail.captureGeneration);
    const rmsDbfs = Number(detail.rmsDbfs);
    const confidence = Number(detail.pitchConfidence);
    const f0 = detail.f0Hz === null || detail.f0Hz === undefined ? null : Number(detail.f0Hz);
    if (!Number.isInteger(generation) || !Number.isFinite(rmsDbfs) || !Number.isFinite(confidence)) return;
    const f0Hz = f0 !== null && f0 >= MIC_PRESENCE_MIN_F0_HZ && f0 <= MIC_PRESENCE_MAX_F0_HZ ? f0 : null;
    const at = now();
    // Capture analysis can arrive faster than the band's 80 ms slots: keep the
    // loudest moment of each slot and the surest pitch in it.
    if (!local) local = { rmsDbfs, f0Hz, confidence };
    else {
      local.rmsDbfs = Math.max(local.rmsDbfs, rmsDbfs);
      if (confidence >= local.confidence) { local.f0Hz = f0Hz; local.confidence = confidence; }
    }
    if (localPushedAt !== null && at - localPushedAt < SLOT_MS - 10) return;
    localPushedAt = at;
    const slot = local;
    local = null;
    if (!roomConfirms(at)) {
      // The room has stopped receiving: the band goes quiet as if the voice had.
      // (Not stale: this phone's capture is still arriving.)
      clearTimeout(staleTimer);
      push(empty());
      return;
    }
    append(`local:${authority.ownerId}:${generation}`, slot.rmsDbfs, slot.f0Hz, clamp(slot.confidence, 0, 1));
  }

  function stopDrain() {
    clearInterval(drainTimer);
    drainTimer = null;
  }

  function adoptAuthority(next) {
    const fresh = next?.authorityFresh === true;
    const mic = next?.lastKnownSnapshot?.room?.mic ?? {};
    const ownerId = fresh && typeof mic.ownerId === 'string' ? mic.ownerId : null;
    const was = authority;
    authority = { fresh, live: fresh && mic.state === 'live' && ownerId !== null, ownerId };
    if (!authority.live || authority.ownerId !== was.ownerId || !was.live) {
      liveAt = authority.live ? now() : null;
      roomAt = null;
      local = null;
      localPushedAt = null;
    }
    if (document.body?.dataset) document.body.dataset.roomMic = authority.live ? 'live' : 'off';

    if (!fresh) {
      // The room's state is unknown (reconnecting): the band keeps its place
      // as a dim line rather than leaving a hole the page closes up over.
      clearTimeout(startingTimer);
      stopDrain();
      resetVoice();
      setPhase('stopped');
      schedule();
      return;
    }

    // A Mic that stopped, or whose connection the room is holding for its
    // owner, keeps its line, dimmed (reconnecting used to read as free: the
    // band's slot emptied and the page closed up over it).
    const held = mic.state === 'interrupted' || mic.state === 'reconnecting';
    if (authority.live) {
      clearTimeout(startingTimer);
      stopDrain();
      setPhase('live');
    } else if (fresh && mic.state === 'starting' && ownerId !== null) {
      clearTimeout(startingTimer);
      // Someone takes over a live Mic: the last singer flows out under the light.
      // Taken again while the band drains: it keeps flowing out, but no longer
      // ends on the free line (that showed Take Mic under a starting Mic).
      if (was.live || drainTimer !== null) drain(false);
      setPhase('starting');
    } else if (was.live && fresh && (mic.state === 'free' || ownerId === null)) {
      drain();
      setPhase('draining');
    } else if (was.live || meter.dataset.phase === 'starting' && held) {
      stopDrain();
      resetVoice();
      setPhase(held ? 'stopped' : 'free');
    } else if (meter.dataset.phase === 'starting' && was.ownerId !== null) {
      // The room had heard this start, and the Mic came free before it went
      // live (put down at once). Kept as starting, the band hid Take Mic for
      // good: the 4 s fallback belongs to a press the room never heard.
      clearTimeout(startingTimer);
      stopDrain();
      resetVoice();
      setPhase('free');
    } else if (meter.dataset.phase !== 'starting' && meter.dataset.phase !== 'draining') {
      setPhase(held ? 'stopped' : 'free');
    }
    schedule();
  }

  /** The band's real size: the drawing is in pixels, so it is never stretched. */
  function measure() {
    const box = meter.getBoundingClientRect?.();
    const w = Math.round(box?.width ?? 0);
    const h = Math.round(box?.height ?? 0);
    if (w <= 0 || h <= 0 || (w === width && h === height)) return;
    width = w;
    height = h;
    centerX = width / 2;
    centerY = height / 2;
    maxAmplitude = height * AMPLITUDE_SHARE;
    // The band spans the window (100vw): on a computer that is the whole screen.
    slotCount = Math.max(2, Math.round(centerX / PX_PER_SLOT)) + 1;
    if (slots.length < slotCount) slots = [...Array.from({ length: slotCount - slots.length }, empty), ...slots];
    svg?.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg?.querySelector('.voice-presence-baseline')?.setAttribute('d', `M 0 ${centerY} L ${width} ${centerY}`);
    drawn = null;
    schedule();
  }
  measure();
  if (typeof ResizeObserver === 'function') new ResizeObserver(measure).observe(meter);

  window.addEventListener('relay-product-authority', (event) => adoptAuthority(event.detail));

  window.addEventListener('relay-room-mic-presence', (event) => {
    const detail = event.detail ?? {};
    if (detail.active !== true) return;
    if (!authority.live || detail.ownerId !== authority.ownerId) return;
    if (ownVoice()) { roomAt = now(); return; }
    const generation = Number(detail.captureGeneration);
    const rmsDbfs = Number(detail.rmsDbfs);
    const bands = Array.isArray(detail.spectrumBands) ? detail.spectrumBands : [];
    const confidence = Number(detail.pitchConfidence);
    const f0 = detail.f0Hz === null || detail.f0Hz === undefined ? null : Number(detail.f0Hz);
    if (!Number.isInteger(generation) || !Number.isFinite(rmsDbfs) || bands.length !== MIC_PRESENCE_BAND_COUNT) return;
    if (!Number.isFinite(confidence)) return;
    const f0Hz = f0 !== null && f0 >= MIC_PRESENCE_MIN_F0_HZ && f0 <= MIC_PRESENCE_MAX_F0_HZ ? f0 : null;
    append(`room:${detail.ownerId}:${generation}`, rmsDbfs, f0Hz, clamp(confidence, 0, 1));
  });

  window.addEventListener('relay-local-mic-level', (event) => takeLocal(event.detail));

  /**
   * The song starting (from stopped or paused, a new song, or a jump) changes
   * what leaks into the Mic at once; the floor relearns it.
   */
  window.addEventListener('relay:playback-view', (event) => {
    const room = event.detail?.room;
    if (!room) return;
    const state = Number(room.state);
    const moving = state === 1 || state === 3;
    const videoId = typeof room.videoId === 'string' ? room.videoId : null;
    const position = Number(room.serverTime);
    const at = Number(event.detail?.roomReceivedAtMs);
    const rate = Number.isFinite(Number(room.playbackRate)) ? Number(room.playbackRate) : 1;
    const before = song;
    song = { moving, videoId, position, at, rate };
    if (!moving) return;
    let started = !before || !before.moving || before.videoId !== videoId;
    if (!started && Number.isFinite(position) && Number.isFinite(before.position)
      && Number.isFinite(at) && Number.isFinite(before.at) && at !== before.at) {
      const expected = before.position + ((at - before.at) / 1000) * before.rate;
      started = Math.abs(position - expected) > SONG_JUMP_S;
    }
    // A page that has only just learnt of the song is not hearing it start.
    if (started && before) relearnUntil = now() + RELEARN_MS;
  });

  // "Take Mic" opens out of the centre of the line (action-language.css): its
  // two halves start joined under the label and part. How far each reaches
  // depends on the label's width, measured after layout and before paint.
  const takeButton = document.querySelector('#start-publisher');
  if (takeButton && typeof ResizeObserver === 'function') {
    const reach = () => {
      const box = takeButton.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(takeButton);
      const label = range.getBoundingClientRect();
      const half = label.left - parseFloat(getComputedStyle(takeButton).columnGap || '0') - box.left;
      if (!(box.width > 0 && label.width > 0 && half > 0)) return;
      const scale = (label.left + label.width / 2 - box.left) / half;
      takeButton.style.setProperty('--mic-line-reach', scale.toFixed(3));
      labelReach = label.left + label.width / 2 - (box.left + half);
    };
    new ResizeObserver(reach).observe(takeButton);
    window.addEventListener('relay-locale-changed', reach);
  }

  // Whether Take Mic is on offer, for the stage to fall back on the band's
  // dim line while the band has not yet heard that the Mic was taken.
  if (takeButton && typeof MutationObserver === 'function') {
    const offered = () => {
      if (!document.body?.dataset) return;
      const on = !takeButton.hidden && !takeButton.disabled && !takeButton.dataset.presenceLabel;
      document.body.dataset.takeLine = on ? 'on' : 'off';
    };
    new MutationObserver(offered).observe(takeButton, { attributes: true, attributeFilter: ['hidden', 'disabled', 'data-presence-label'] });
    offered();
  }

  // Putting the Mic down drains the band for up to 1.6 s, with Take Mic held
  // back so the two never show together. The room is free the whole time, so
  // a press on the draining band takes the Mic: the band is where Take Mic
  // will be, and the light rises from where the drain has got to.
  meter?.closest?.('.voice-input-evidence')?.addEventListener('click', () => {
    if (meter.dataset.phase !== 'draining' || document.body?.dataset.takeLine !== 'on') return;
    takeButton?.click();
  });

  // Pressing the free line starts the light at once, before the room answers;
  // if no Mic follows, the line goes back to free.
  document.querySelector('#start-publisher')?.addEventListener('click', (event) => {
    if (event.currentTarget.dataset.presenceLabel) return;
    setPhase('starting');
    clearTimeout(startingTimer);
    startingTimer = setTimeout(() => {
      if (meter.dataset.phase === 'starting' && !authority.live) setPhase('free');
    }, STARTING_TIMEOUT_MS);
  });

  setPhase('free');
  adoptAuthority(window.relayProductAuthority ?? null);
}

