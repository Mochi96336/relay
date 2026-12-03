import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { diagnosticsTranslator } from '../public/diagnostics-copy.js';
import { describeDuetMic, describeDuetTiming } from '../public/duet-diagnostics-model.js';

type Facts = Record<string, any>;

const zh = diagnosticsTranslator('zh-Hant');

/** A duet with B mixed in on Content, shaped like product-status and /statusz. */
function duetFacts(overrides: (facts: Facts) => void = () => {}): Facts {
  const facts: Facts = {
    product: {
      room: {
        mic: { state: 'live', ownerNickname: 'Ann' },
        duet: { secondaryId: 'b', secondaryNickname: 'Bo', state: 'singing' },
      },
    },
    source: { timingMode: 'acoustic-calibration', activeCalibrationKind: 'content', appliedMicAdvanceMs: 150 },
    statusz: {
      audio: {
        duetSecondary: {
          audible: true, blend: 1, lagMs: 180, targetLagMs: 180, gainDb: 24,
          gapSamples: 0, starvedSamples: 0, mixedFrames: 500, recentlyHeard: true,
          bufferedSamples: 9_600, headroomMs: 200, sampleRate: 48_000,
        },
        duetIngress: { accepted: 500, rejected: {}, lastRejected: null, codec: 'opus' },
        duetContent: { submitted: 4, applied: 2, rejected: 1, timedOut: 1, lastFailureReason: null,
          primaryLagMs: 41, secondaryLagMs: 160 },
        duetYoutube: { lagSource: 'content', mic: { ageMs: 400 }, backing: { ageMs: 900 }, calculation: null },
      },
    },
  };
  overrides(facts);
  return facts;
}

function byKey(rows: Array<{ key: string }>) {
  return Object.fromEntries(rows.map((row) => [row.key, row])) as Record<string, any>;
}

describe('second Mic diagnostics', () => {
  it('stays out of a solo room entirely', () => {
    const facts = duetFacts((f) => { delete f.product.room.duet; });
    assert.equal(describeDuetMic(facts), null);
    assert.equal(describeDuetTiming(facts), null);
  });

  it('names both singers and says B is in the mix', () => {
    const block = describeDuetMic(duetFacts())!;
    assert.equal(block.title, 'Second Mic · Bo');
    assert.equal(block.mainTitle, 'Main Mic · Ann');
    const rows = byKey(block.rows);
    assert.equal(rows.duetState.value, 'In the mix');
    assert.equal(rows.duetState.tone, 'ok');
    assert.equal(rows.duetEncoding.value, 'Opus');
    assert.equal(rows.duetGain.value, '+24 dB');
    assert.equal(rows.duetGaps.value, '0 ms');
    assert.equal(rows.duetGaps.tone, 'ok');
  });

  it("shows B's own device and input once B's page reports them, and nothing it has not", () => {
    assert.equal(byKey(describeDuetMic(duetFacts())!.rows).duetDevice, undefined, 'no report, no rows');
    const rows = byKey(describeDuetMic(duetFacts((f) => {
      f.statusz.audio.duetCapture = {
        capture: { echoCancellation: false, noiseSuppression: false, autoGainControl: false,
          audioSessionType: null, inputLabel: 'AirPods Pro', device: 'iPhone iOS 18.6' },
        captureLevel: { peakDbfs: -0.4, rmsDbfs: -14 }, inputClipping: true, narrowbandHz: 8_000, ageMs: 500,
      };
    }))!.rows);
    assert.equal(rows.duetDevice.value, 'AirPods Pro · iPhone iOS 18.6');
    assert.equal(rows.duetDevice.tone, 'warn', 'a Bluetooth name is flagged as the main Mic\'s is');
    assert.equal(rows.duetInput.value, '0 dBFS peak');
    assert.equal(rows.duetInput.tone, 'warn');
  });

  it('shows what auto balance takes away, only when the room runs it', () => {
    const balance = { verdict: null, differenceDb: 12, correctionDb: 5, windows: 10, windowsNeeded: 10 };
    const withBalance = (applied: unknown) => byKey(describeDuetMic(duetFacts((f) => {
      f.statusz.audio.duetBalance = { ...balance, applied };
    }), zh)!.rows);
    const off = withBalance(null);
    assert.equal(off.duetBalance.value, '小 12 dB');
    assert.equal(off.duetAutoBalance, undefined);
    assert.equal(withBalance({ targetDb: 5, primaryCutDb: 4.6, secondaryCutDb: 0 }).duetAutoBalance.value, '主 Mic 降 5 dB');
    assert.equal(withBalance({ targetDb: -3, primaryCutDb: 0, secondaryCutDb: 3 }).duetAutoBalance.value, '副 Mic 降 3 dB');
    assert.equal(withBalance({ targetDb: 0, primaryCutDb: 0, secondaryCutDb: 0 }).duetAutoBalance.value, '不調整');
  });

  it('does not call a joined B normal before it is mixed', () => {
    const joined = byKey(describeDuetMic(duetFacts((f) => {
      f.product.room.duet.state = 'joined';
      f.statusz.audio.duetSecondary = null;
      f.statusz.audio.duetIngress.codec = null;
    }))!.rows);
    assert.equal(joined.duetState.value, 'Joined');
    assert.equal(joined.duetState.tone, 'neutral');
    // Nothing measured for B yet: no gain, gaps or codec rows to imply one.
    assert.deepEqual(Object.keys(joined), ['duetState']);

    const aligning = byKey(describeDuetMic(duetFacts((f) => { f.product.room.duet.state = 'aligning'; }))!.rows);
    assert.equal(aligning.duetState.value, 'Measuring timing');
  });

  it('says B stopped when B is mixed but its audio no longer arrives', () => {
    const rows = byKey(describeDuetMic(duetFacts((f) => {
      f.product.room.duet.state = 'aligning';
      f.statusz.audio.duetSecondary.recentlyHeard = false;
    }))!.rows);
    assert.equal(rows.duetState.value, 'Audio stopped');
    assert.equal(rows.duetState.tone, 'bad');
  });

  it('reports B gaps in milliseconds at B sample rate, as totals', () => {
    const rows = byKey(describeDuetMic(duetFacts((f) => {
      f.statusz.audio.duetSecondary.gapSamples = 4_800;
      f.statusz.audio.duetSecondary.starvedSamples = 960;
    }))!.rows);
    assert.equal(rows.duetGaps.value, '120 ms');
    assert.match(rows.duetGaps.note, /lost 100 ms, not yet arrived 20 ms/);
    assert.equal(rows.duetGaps.tone, 'neutral');
  });

  it('keeps packet counts and room state in the fold', () => {
    const block = describeDuetMic(duetFacts((f) => {
      f.statusz.audio.duetIngress.rejected = { 'duplicate-packet': 3 };
      f.statusz.audio.duetIngress.lastRejected = 'duplicate-packet';
    }))!;
    assert.ok(!block.rows.some((row) => row.key === 'duetPackets'));
    const advanced = byKey(block.advanced);
    assert.equal(advanced.duetPackets.value, '500 accepted');
    assert.match(advanced.duetPackets.note, /duplicate-packet ×3/);
    assert.equal(advanced.duetBuffered.value, '200 ms');
  });

  it('puts A and B compensation side by side and names what B rests on', () => {
    const block = describeDuetTiming(duetFacts())!;
    const rows = byKey(block.rows);
    assert.equal(rows.duetMainOffset.label, 'Main Mic · Ann');
    assert.equal(rows.duetMainOffset.value, '+150 ms', 'signed, as the main Mic and Realign show it');
    assert.equal(rows.duetMainOffset.note, 'Song content');
    assert.equal(rows.duetSecondOffset.label, 'Second Mic · Bo');
    assert.equal(rows.duetSecondOffset.value, '+180 ms');
    assert.match(rows.duetSecondOffset.note, /^Song content/);
    assert.equal(rows.duetSecondOffset.tone, 'ok');
  });

  it('says when B is heard late past what the mix can wait for, and how far ahead its song plays', () => {
    const clamped = byKey(describeDuetTiming(duetFacts((f) => {
      f.statusz.audio.duetYoutube.lagSource = 'youtube-time';
      f.statusz.audio.duetSecondary.lagMs = 1505;
      f.statusz.audio.duetSecondary.targetLagMs = 1505;
      f.statusz.audio.duetSecondary.appliedLagMs = 200;
    }))!.rows);
    assert.match(clamped.duetSecondOffset.note, /Heard 1305 ms late/);
    assert.equal(clamped.duetSecondOffset.tone, 'warn');

    const led = byKey(describeDuetTiming(duetFacts((f) => {
      f.statusz.audio.duetSecondary.appliedLagMs = 180;
      f.statusz.audio.duetLead = { leadMs: 1610, appliedMs: 1610 };
    }), zh)!.rows);
    assert.doesNotMatch(led.duetSecondOffset.note, /晚/);
    assert.match(led.duetSecondOffset.note, /早 1610 ms 播放/);
    assert.equal(led.duetSecondOffset.tone, 'ok');
  });

  it('never presents a YouTube time estimate as a Content measurement', () => {
    const rows = byKey(describeDuetTiming(duetFacts((f) => {
      f.statusz.audio.duetYoutube.lagSource = 'youtube-time';
      f.statusz.audio.duetSecondary.lagMs = 170;
      f.statusz.audio.duetSecondary.targetLagMs = 190;
    }))!.rows);
    assert.match(rows.duetSecondOffset.note, /^YouTube time estimate/);
    assert.match(rows.duetSecondOffset.note, /Moving toward \+190 ms/);
    assert.equal(rows.duetSecondOffset.tone, 'neutral');

    const songless = byKey(describeDuetTiming(duetFacts((f) => {
      f.statusz.audio.duetYoutube.lagSource = 'no-song';
    }))!.rows);
    assert.match(songless.duetSecondOffset.note, /^No song/);

    const none = byKey(describeDuetTiming(duetFacts((f) => {
      f.statusz.audio.duetYoutube.lagSource = null;
      f.statusz.audio.duetSecondary.lagMs = null;
      f.statusz.audio.duetSecondary.targetLagMs = null;
    }))!.rows);
    assert.equal(none.duetSecondOffset.value, 'Not measured yet');
  });

  it('keeps per-singer Content readiness and anchor ages in the timing fold', () => {
    const advanced = byKey(describeDuetTiming(duetFacts((f) => {
      f.statusz.audio.duetContent.secondaryLagMs = null;
      f.statusz.audio.duetContent.lastFailureReason = 'worker-timeout';
    }))!.advanced);
    assert.equal(advanced.duetReadiness.value, 'Main measured · Second measuring');
    assert.equal(advanced.duetContent.value, '2 of 4 used');
    assert.match(advanced.duetContent.note, /worker-timeout/);
    assert.equal(advanced.duetContent.tone, 'warn');
    assert.equal(advanced.duetAnchors.value, 'Second Mic 0.4 s ago · Robot 0.9 s ago');
  });

  it('reads in Chinese', () => {
    const mic = describeDuetMic(duetFacts(), zh)!;
    assert.equal(mic.title, '副 Mic · Bo');
    assert.equal(byKey(mic.rows).duetState.value, '已混入');
    const timing = byKey(describeDuetTiming(duetFacts(), zh)!.rows);
    assert.equal(timing.duetMainOffset.note, '歌曲內容');
  });
});

describe('second Mic blocks in Technical details', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const system = readFileSync(new URL('../public/system-details.js', import.meta.url), 'utf8');

  it('sit inside the Mic and Timing tabs, hidden until a second Mic joins', () => {
    const panel = (name: string) => {
      const start = html.indexOf(`data-diagnostics-panel="${name}"`);
      return html.slice(start, html.indexOf('</section>', start));
    };
    assert.match(panel('mic'), /<div id="diag-duet-mic" hidden>/);
    assert.match(panel('timing'), /<div id="diag-duet-timing" hidden>/);
    assert.match(panel('mic'), /<p id="diag-mic-main-heading" class="diagnostic-group" hidden><\/p>/);
    assert.doesNotMatch(html, /data-diagnostics-tab="duet"/);
    assert.match(system, /renderDuet\(facts\)/);
  });
});

describe('second Mic test tone', () => {
  it('shows the measured Mic path, and why it was not measured', () => {
    const measured = byKey(describeDuetTiming(duetFacts((f) => {
      f.statusz.audio.duetProbe = { state: 'measured', micLatencyMs: 182, correlation: 0.8, failureReason: null };
      f.statusz.audio.duetYoutube.lagSource = 'probe';
    }))!.advanced);
    assert.equal(measured.duetProbe.value, 'Mic path 182 ms');
    const failed = byKey(describeDuetTiming(duetFacts((f) => {
      f.statusz.audio.duetProbe = { state: 'failed', micLatencyMs: null, correlation: 0.1, failureReason: 'not heard (headphones?)' };
    }))!.advanced);
    assert.equal(failed.duetProbe.value, 'Not measured');
    assert.equal(failed.duetProbe.note, 'not heard (headphones?)');
    assert.equal(failed.duetProbe.tone, 'warn');
  });
});
