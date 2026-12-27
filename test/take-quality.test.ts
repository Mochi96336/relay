import assert from 'node:assert/strict';
import test from 'node:test';

import type { MixFrameEvidence } from '../src/audio-session.js';
import {
  TAKE_QUALITY_POLICY_VERSION,
  TakeQualityTracker,
  assessTakeQuality,
  type TakeQualityFrameState,
} from '../src/take-quality.js';
import { cleanTakeQualityEvidence } from './support/take-quality-evidence.js';

const RATE = 48_000;

function mixedFrame(patch: Partial<MixFrameEvidence> = {}): MixFrameEvidence {
  return {
    micGapSamples: 0,
    backingGapSamples: 0,
    micStarvedSamples: 0,
    backingStarvedSamples: 0,
    micUnavailableSamples: 0,
    backingUnavailableSamples: 0,
    clippedSamples: 0,
    micInputClippedSamples: 0,
    limitedSamples: 0,
    heavyLimitedSamples: 0,
    unheaderedSamples: 0,
    ...patch,
  };
}

function frameState(patch: Partial<TakeQualityFrameState> = {}): TakeQualityFrameState {
  return {
    timingMode: 'acoustic-calibration',
    calibrationStale: false,
    alignmentClamped: false,
    robotRoute: false,
    robotDeltaFresh: true,
    timingDivergenceMs: null,
    ...patch,
  };
}

function tracker() {
  return new TakeQualityTracker({ sampleRate: RATE });
}

test('Take quality is driven by exact mixed-frame evidence, not epoch counters', () => {
  const quality = tracker();
  quality.observeFrame(960, frameState(), mixedFrame());

  const result = quality.assessment();
  assert.equal(result.verdict, 'clean');
  assert.equal(result.evidence.sampleRate, RATE);
  assert.equal(result.evidence.recordedDurationMs, 20);
  assert.equal(result.evidence.micGapSamples, 0);
  assert.equal(result.evidence.micGapMs, 0);
  assert.equal(result.evidence.backingGapSamples, 0);
  assert.equal(result.evidence.micStarvedFrames, 0);
  assert.equal(result.evidence.clippedSamples, 0);
  assert.equal(result.evidence.limitedSamples, 0);
  assert.equal(result.evidence.unheadered, false);
});

test('a gap already known by the mixer is charged when the recorded frame actually reads it', () => {
  const quality = tracker();
  quality.observeFrame(960, frameState(), mixedFrame({ micGapSamples: 960 }));

  const result = quality.assessment();
  assert.equal(result.evidence.micGapSamples, 960);
  assert.equal(result.evidence.micGapMs, 20);
  assert.equal(result.verdict, 'review');
  assert.equal(result.issues.some((issue) => issue.code === 'mic-pcm-gap'), true);
});

test('future mixer gaps do not affect a frame whose exact evidence is complete', () => {
  const quality = tracker();
  quality.observeFrame(960, frameState(), mixedFrame());

  const result = quality.assessment();
  assert.equal(result.evidence.micGapSamples, 0);
  assert.equal(result.evidence.micGapMs, 0);
  assert.equal(result.verdict, 'clean');
});

test('Take quality accumulates timing duration from exact frames accepted by the recorder', () => {
  const quality = tracker();

  quality.observeFrame(960, frameState({
    timingMode: 'network-estimate',
    calibrationStale: true,
    alignmentClamped: true,
    robotRoute: true,
    robotDeltaFresh: false,
  }), mixedFrame({ micUnavailableSamples: 960 }));
  quality.observeFrame(960, frameState(), mixedFrame({ backingUnavailableSamples: 960 }));

  const result = quality.assessment();
  assert.equal(result.evidence.recordedSamples, 1_920);
  assert.equal(result.evidence.recordedDurationMs, 40);
  assert.equal(result.evidence.micUnavailableSamples, 960);
  assert.equal(result.evidence.micUnavailableMs, 20);
  assert.equal(result.evidence.backingUnavailableSamples, 960);
  assert.equal(result.evidence.backingUnavailableMs, 20);
  assert.equal(result.evidence.networkEstimateSamples, 960);
  assert.equal(result.evidence.networkEstimateMs, 20);
  assert.equal(result.evidence.calibrationStaleSamples, 960);
  assert.equal(result.evidence.calibrationStaleMs, 20);
  assert.equal(result.evidence.alignmentClampedSamples, 960);
  assert.equal(result.evidence.alignmentClampedMs, 20);
  assert.equal(result.evidence.robotDeltaMissingSamples, 960);
  assert.equal(result.evidence.robotDeltaMissingMs, 20);
  assert.equal(result.verdict, 'review');
});

test('a complete buffered frame carries no unavailable evidence regardless of transport context', () => {
  const quality = tracker();
  quality.observeFrame(960, frameState(), mixedFrame());

  const result = quality.assessment();
  assert.equal(result.evidence.micUnavailableSamples, 0);
  assert.equal(result.evidence.micUnavailableMs, 0);
  assert.equal(result.evidence.backingUnavailableSamples, 0);
  assert.equal(result.evidence.backingUnavailableMs, 0);
  assert.equal(result.verdict, 'clean');
});

test('partial starvation preserves sub-millisecond loss without inflating it to whole frames', () => {
  const quality = tracker();
  for (let i = 0; i < 13; i += 1) {
    quality.observeFrame(960, frameState(), mixedFrame({ micStarvedSamples: 1 }));
  }

  const result = quality.assessment();
  assert.equal(result.evidence.micStarvedFrames, 13);
  assert.equal(result.evidence.micStarvedSamples, 13);
  assert.equal(result.evidence.micStarvedMs, (13 / RATE) * 1000);
  assert.equal(result.issues.find((issue) => issue.code === 'mic-starvation')?.severity, 'warning');
  assert.equal(result.verdict, 'review');
});

test('raw microphone input clipping reviews the Take without pretending the final sum clipped', () => {
  const quality = tracker();
  quality.observeFrame(960, frameState(), mixedFrame({
    micInputClippedSamples: 6,
    clippedSamples: 0,
  }));

  const result = quality.assessment();
  assert.equal(result.policyVersion, 'take-quality-v6');
  assert.equal(result.evidence.micInputClippedSamples, 6);
  assert.equal(result.evidence.micInputClippedMs, (6 / RATE) * 1000);
  assert.equal(result.evidence.clippedSamples, 0);
  assert.equal(result.verdict, 'review');
  assert.deepEqual(result.issues.map((issue) => issue.code), ['mic-input-clipping']);
  assert.equal(result.issues[0]?.severity, 'warning');
});

test('a worklet input gap prevents a padded-silence Take from assessing clean', () => {
  const quality = tracker();
  quality.observeFrame(960, frameState(), mixedFrame());
  quality.noteEvent('mic-input-gap');
  quality.observeFrame(960, frameState(), mixedFrame());

  const result = quality.assessment();
  assert.equal(result.policyVersion, 'take-quality-v6');
  assert.equal(result.evidence.events['mic-input-gap'], 1);
  assert.equal(result.verdict, 'review');
  assert.deepEqual(
    result.issues.filter((issue) => issue.code === 'mic-input-gap').map((issue) => ({
      severity: issue.severity,
      value: issue.value,
      unit: issue.unit,
    })),
    [{ severity: 'warning', value: 1, unit: 'events' }],
  );
});

test('microphone limiting is retained as evidence but is not itself a failed Take', () => {
  const quality = tracker();
  quality.observeFrame(960, frameState(), mixedFrame({ limitedSamples: 960 }));

  const result = quality.assessment();
  assert.equal(result.evidence.limitedSamples, 960);
  assert.equal(result.evidence.limitedMs, 20);
  assert.equal(result.verdict, 'clean');
  assert.deepEqual(result.issues, []);
});

test('legacy unpositioned PCM is scoped to samples actually mixed into the Take', () => {
  const quality = tracker();
  quality.observeFrame(960, frameState(), mixedFrame());
  assert.equal(quality.assessment().evidence.unheadered, false);

  quality.observeFrame(960, frameState(), mixedFrame({ unheaderedSamples: 480 }));
  const result = quality.assessment();
  assert.equal(result.evidence.unheaderedSamples, 480);
  assert.equal(result.evidence.unheadered, true);
  assert.equal(result.verdict, 'review');
  assert.equal(result.issues.some((issue) => issue.code === 'unheadered-pcm'), true);
});

test('transport changes are review evidence, not proof that audible recording was damaged', () => {
  const quality = tracker();
  quality.observeFrame(960, frameState(), mixedFrame());
  quality.noteEvent('mic-transport-disconnected');
  quality.noteEvent('mic-transport-connected');
  quality.observeFrame(960, frameState(), mixedFrame());

  const result = quality.assessment();
  assert.equal(result.verdict, 'review');
  assert.equal(result.evidence.events['mic-transport-disconnected'], 1);
  assert.equal(result.evidence.events['mic-transport-connected'], 1);
  assert.deepEqual(
    result.issues.filter((issue) => issue.code === 'transport-instability').map((issue) => issue.severity),
    ['warning'],
  );
});

test('sustained missing audio and impossible timing correction make a Take degraded', () => {
  const result = assessTakeQuality(cleanTakeQualityEvidence({
    micUnavailableSamples: 12_480,
    micUnavailableMs: 260,
    alignmentClampedSamples: 14_400,
    alignmentClampedMs: 300,
  }));
  assert.equal(result.policyVersion, TAKE_QUALITY_POLICY_VERSION);
  assert.equal(result.verdict, 'degraded');
  assert.equal(
    result.issues.filter((issue) => issue.severity === 'critical').map((issue) => issue.code).sort().join(','),
    'alignment-clamped,mic-unavailable',
  );
});

test('small clipping asks for review while sustained clipping is degraded', () => {
  const small = assessTakeQuality(cleanTakeQualityEvidence({ clippedSamples: 240, clippedMs: 5 }));
  assert.equal(small.verdict, 'review');
  assert.equal(small.issues.find((issue) => issue.code === 'output-clipping')?.severity, 'warning');

  const sustained = assessTakeQuality(cleanTakeQualityEvidence({ clippedSamples: 960, clippedMs: 20 }));
  assert.equal(sustained.verdict, 'degraded');
  assert.equal(sustained.issues.find((issue) => issue.code === 'output-clipping')?.severity, 'critical');
});

test('controlled server shutdown is explicit review evidence', () => {
  const quality = tracker();
  quality.observeFrame(960, frameState(), mixedFrame());
  quality.noteEvent('server-shutdown');

  const result = quality.assessment();
  assert.equal(result.evidence.events['server-shutdown'], 1);
  assert.equal(result.verdict, 'review');
  assert.equal(result.issues.some((issue) => issue.code === 'recording-interrupted'), true);
});

test('a Take preserves timing error while the live read head waits for its correction', () => {
  const quality = tracker();
  // Waiting for a quiet jump can leave the audible alignment behind the target
  // while the measurement and transport still read healthy.
  quality.observeFrame(960, frameState({ timingDivergenceMs: 450 }), mixedFrame());

  const result = quality.assessment();
  assert.equal(result.evidence.timingDivergedSamples, 960);
  assert.equal(result.evidence.timingDivergedMs, 20);
  assert.equal(result.evidence.peakTimingDivergenceMs, 450);
  assert.equal(result.evidence.calibrationStaleMs, 0);
  assert.equal(result.evidence.robotDeltaMissingMs, 0);
  assert.equal(result.evidence.networkEstimateMs, 0);
  assert.notEqual(result.verdict, 'clean');
  assert.equal(result.issues.some((issue) => issue.code === 'timing-diverged'), true);
});

test('divergence below the mixer own re-apply threshold is player jitter, not drift', () => {
  const quality = tracker();
  quality.observeFrame(960, frameState({ timingDivergenceMs: 39 }), mixedFrame());
  quality.observeFrame(960, frameState({ timingDivergenceMs: -39 }), mixedFrame());

  const result = quality.assessment();
  assert.equal(result.evidence.timingDivergedSamples, 0);
  assert.equal(result.evidence.timingHeldOffSamples, 0);
  assert.equal(result.evidence.peakTimingDivergenceMs, 39);
  assert.equal(result.verdict, 'clean');
});

test('divergence is charged by magnitude in either direction', () => {
  const quality = tracker();
  quality.observeFrame(960, frameState({ timingDivergenceMs: -820 }), mixedFrame());

  const result = quality.assessment();
  assert.equal(result.evidence.timingDivergedSamples, 960);
  assert.equal(result.evidence.peakTimingDivergenceMs, 820);
});

test('an unknown desired alignment is not evidence of divergence', () => {
  const quality = tracker();
  quality.observeFrame(960, frameState({ timingDivergenceMs: null }), mixedFrame());

  const result = quality.assessment();
  assert.equal(result.evidence.timingDivergedSamples, 0);
  assert.equal(result.verdict, 'clean');
});

test('sustained divergence degrades the Take rather than only asking for review', () => {
  const result = assessTakeQuality(cleanTakeQualityEvidence({
    timingDivergedSamples: 14_400,
    timingDivergedMs: 300,
    peakTimingDivergenceMs: 512,
    timingDivergenceToleranceMs: 150,
  }));
  assert.equal(result.verdict, 'degraded');
  const issue = result.issues.find((candidate) => candidate.code === 'timing-diverged');
  assert.equal(issue?.severity, 'critical');
  // The message names both the drift and the line it crossed, so a stored
  // assessment can be read without knowing the deployment's configuration.
  assert.match(String(issue?.message), /512 ms/);
  assert.match(String(issue?.message), /150 ms/);
});

test('the tolerance is the mixer own re-apply threshold, not a number of our own', () => {
  // Deployments tune RELAY_CALIBRATION_DELTA_REAPPLY_MS; this Pi runs 150.
  // Below that line the mixer deliberately declines to chase the delta, so an
  // ordinary Take sits inside the band for its whole duration. Charging it
  // would fire on healthy recordings.
  const lenient = new TakeQualityTracker({ sampleRate: RATE, timingDivergenceToleranceMs: 150 });
  lenient.observeFrame(960, frameState({ timingDivergenceMs: 120 }), mixedFrame());

  const lenientResult = lenient.assessment();
  assert.equal(lenientResult.evidence.timingDivergedSamples, 0);
  assert.equal(lenientResult.verdict, 'clean');
  // Not charged, but not hidden either: a zero here once read as aligned.
  assert.equal(lenientResult.evidence.peakTimingDivergenceMs, 120);
  assert.equal(lenientResult.evidence.timingHeldOffSamples, 960);
  assert.equal(lenientResult.evidence.timingHeldOffMs, 20);

  // The same live error exceeds a stricter mixer's normal correction tolerance.
  const strict = new TakeQualityTracker({ sampleRate: RATE, timingDivergenceToleranceMs: 40 });
  strict.observeFrame(960, frameState({ timingDivergenceMs: 120 }), mixedFrame());

  const strictResult = strict.assessment();
  assert.equal(strictResult.evidence.timingDivergedSamples, 960);
  assert.equal(strictResult.evidence.timingHeldOffSamples, 0);
  assert.equal(strictResult.verdict, 'review');
});

test('a stored assessment records the tolerance it applied', () => {
  // The policy version says which rule ran; this says the one number that rule
  // was parameterised by, so an archived verdict stays readable.
  const quality = new TakeQualityTracker({ sampleRate: RATE, timingDivergenceToleranceMs: 150 });
  quality.observeFrame(960, frameState({ timingDivergenceMs: 400 }), mixedFrame());

  const result = quality.assessment();
  assert.equal(result.evidence.timingDivergenceToleranceMs, 150);
  assert.equal(result.evidence.timingDivergedSamples, 960);
});

test('an unconfigured or nonsense tolerance falls back to the documented default', () => {
  for (const timingDivergenceToleranceMs of [undefined, 0, -10, Number.NaN]) {
    const quality = new TakeQualityTracker({ sampleRate: RATE, timingDivergenceToleranceMs });
    quality.observeFrame(960, frameState({ timingDivergenceMs: 45 }), mixedFrame());

    const result = quality.assessment();
    assert.equal(result.evidence.timingDivergenceToleranceMs, 40, `tolerance ${timingDivergenceToleranceMs}`);
    assert.equal(result.evidence.timingDivergedSamples, 960);
  }
});

test('a Take records which timing placed each part of it and how hard the voice was held down', () => {
  const tracker = new TakeQualityTracker({ sampleRate: RATE, timingDivergenceToleranceMs: 40 });
  tracker.noteTimingAtStart({
    appliedCalibrationKind: 'none',
    estimateSource: 'sample-song',
    calibrationError: 'Mic probe correlation 0.385 is below 0.5.',
  });
  // Later calls do not rewrite what the recording started with.
  tracker.noteTimingAtStart({ appliedCalibrationKind: 'boot-probe', estimateSource: null, calibrationError: null });

  const frame = RATE / 100;
  tracker.observeFrame(frame, frameState({ timingMode: 'network-estimate', estimateSource: 'sample-song' }),
    mixedFrame({ limitedSamples: frame, heavyLimitedSamples: frame / 2 }));
  tracker.observeFrame(frame, frameState({ timingMode: 'network-estimate', estimateSource: 'transport' }), mixedFrame());
  tracker.observeFrame(frame, frameState({ appliedCalibrationKind: 'boot-probe' }), mixedFrame());
  tracker.observeFrame(frame, frameState({ appliedCalibrationKind: 'content' }), mixedFrame());

  const { evidence: recorded, issues } = tracker.assessment();
  assert.equal(recorded.networkEstimateSamples, 2 * frame);
  assert.equal(recorded.sampleSongEstimateSamples, frame);
  assert.equal(recorded.sampleSongEstimateMs, 10);
  assert.equal(recorded.bootProbeAlignedSamples, frame);
  assert.equal(recorded.contentAlignedSamples, frame);
  assert.equal(recorded.limitedSamples, frame);
  assert.equal(recorded.heavyLimitedSamples, frame / 2);
  assert.equal(recorded.heavyLimitedMs, 5);
  assert.deepEqual(recorded.timingAtStart, {
    appliedCalibrationKind: 'none',
    estimateSource: 'sample-song',
    calibrationError: 'Mic probe correlation 0.385 is below 0.5.',
  });
  assert.match(
    issues.find((issue) => issue.code === 'timing-fallback')?.message ?? '',
    /\(10 ms sample\/song estimate, 10 ms without one\)/,
  );
});

test('a stored Take without timing provenance keeps its old fallback message', () => {
  const assessed = assessTakeQuality(cleanTakeQualityEvidence({ networkEstimateSamples: RATE, networkEstimateMs: 1_000 }));
  assert.equal(
    assessed.issues.find((issue) => issue.code === 'timing-fallback')?.message,
    'Part of the Take used network-estimate timing instead of an applicable acoustic calibration.',
  );
});

test("the second singer is judged as a voice in the Take, by the same rule as A", () => {
  const quality = tracker();
  quality.observeFrame(960, frameState(), mixedFrame());
  // B allowed to sound, then B's media stalls for 300 ms while A is fine.
  quality.observeFrame(960, frameState(), mixedFrame({
    secondaryAudibleSamples: 960, secondaryGapSamples: 0, secondaryStarvedSamples: 0,
  }));
  for (let i = 0; i < 15; i += 1) {
    quality.observeFrame(960, frameState(), mixedFrame({
      secondaryAudibleSamples: 960, secondaryGapSamples: 0, secondaryStarvedSamples: 960,
    }));
  }
  quality.observeFrame(960, frameState(), mixedFrame({
    secondaryAudibleSamples: 960, secondaryGapSamples: 48, secondaryStarvedSamples: 0,
  }));

  const result = quality.assessment();
  assert.equal(result.policyVersion, 'take-quality-v6');
  assert.equal(result.evidence.secondaryAudibleMs, 17 * 20);
  assert.equal(result.evidence.secondaryStarvedMs, 300);
  assert.equal(result.evidence.secondaryGapMs, 1);
  assert.deepEqual(
    result.issues.map((issue) => [issue.code, issue.severity]),
    [['second-mic-pcm-gap', 'warning'], ['second-mic-starvation', 'critical']],
    "A's own evidence stays clean; only B's part is flagged",
  );
  assert.equal(result.verdict, 'degraded');
});

test('an N=1 Take carries no second-singer evidence at all', () => {
  const quality = tracker();
  quality.observeFrame(960, frameState(), mixedFrame());
  const result = quality.assessment();
  assert.equal('secondaryAudibleSamples' in result.evidence, false);
  assert.equal('secondaryStarvedMs' in result.evidence, false);
  assert.equal(result.verdict, 'clean');
});


test('the Take counts how much of it had a Mic up, so a Take of the song alone reads as one', () => {
  const quality = tracker();
  quality.observeFrame(960, frameState(), mixedFrame({ micUnavailableSamples: 960, micExpectedSamples: 0 }));
  quality.observeFrame(960, frameState(), mixedFrame({ micExpectedSamples: 960 }));
  quality.observeFrame(960, frameState(), mixedFrame());

  const evidence = quality.assessment().evidence;
  assert.equal(evidence.micExpectedSamples, 960);
  assert.equal(evidence.micExpectedMs, 20);
  assert.equal(tracker().assessment().evidence.micExpectedSamples, 0);
});

test('once the singer has put the Mic down, the song playing on is not a fault of the Take', () => {
  const quality = tracker();
  const alone = { micHeld: false, timingMode: 'network-estimate', robotRoute: true, robotDeltaFresh: false } as const;
  for (let i = 0; i < 50; i++) quality.observeFrame(960, frameState({ micHeld: true }), mixedFrame({ micExpectedSamples: 960 }));
  // Put down, but the last of the voice is still playing out: still the voice's timing.
  quality.observeFrame(960, frameState({ ...alone }), mixedFrame({ micExpectedSamples: 960 }));
  for (let i = 0; i < 500; i++) {
    quality.observeFrame(960, frameState({ ...alone }), mixedFrame({ micUnavailableSamples: 960, micExpectedSamples: 0 }));
  }

  const result = quality.assessment();
  assert.equal(result.evidence.micUnavailableMs, 0);
  assert.equal(result.evidence.networkEstimateMs, 20);
  assert.equal(result.evidence.robotDeltaMissingMs, 20);
  assert.equal(result.verdict, 'review');
  // How long the song played alone is still on record.
  assert.equal(result.evidence.micUnheldMs, 10_000);
});

test('a Mic that drops while someone holds it still counts against the Take', () => {
  const quality = tracker();
  for (let i = 0; i < 50; i++) {
    quality.observeFrame(960, frameState({ micHeld: true, timingMode: 'network-estimate' }),
      mixedFrame({ micUnavailableSamples: 960, micExpectedSamples: 0 }));
  }
  const result = quality.assessment();
  assert.equal(result.evidence.micUnheldMs, 0);
  assert.equal(result.evidence.micUnavailableMs, 1000);
  assert.equal(result.evidence.networkEstimateMs, 1000);
  assert.equal(result.verdict, 'degraded');
});

test('a song playing in the room but arriving silent is named, and degrades the Take when long', () => {
  const run = (quality: TakeQualityTracker, ms: number, silent: boolean, songPlaying = true) => {
    for (let at = 0; at < ms; at += 20) {
      quality.observeFrame(960, frameState({ songPlaying }), mixedFrame(silent ? { backingDigitalSilence: true } : {}));
    }
  };

  const pause = tracker();
  run(pause, 5_000, false);
  run(pause, 2_980, true);
  run(pause, 1_000, false);
  run(pause, 2_980, true);
  assert.equal(pause.assessment().evidence.backingSilentMs, 0, 'short pauses in the music do not add up');
  assert.equal(pause.assessment().verdict, 'clean');

  const short = tracker();
  run(short, 5_000, false);
  run(short, 7_000, true);
  assert.equal(short.assessment().evidence.backingSilentMs, 7_000, 'the stretch counts from its beginning');
  assert.equal(short.assessment().verdict, 'review');

  const long = tracker();
  run(long, 61_760, true);
  const result = long.assessment();
  assert.equal(result.verdict, 'degraded');
  assert.deepEqual(
    result.issues.map(({ code, severity, value }) => ({ code, severity, value })),
    [{ code: 'backing-unavailable', severity: 'critical', value: 61_760 }],
  );

  const paused = tracker();
  run(paused, 60_000, true, false);
  assert.equal(paused.assessment().verdict, 'clean', 'a paused song is meant to be silent');

  const voiceOnly = new TakeQualityTracker({ sampleRate: RATE, backingExpected: false });
  run(voiceOnly, 60_000, true);
  assert.equal(voiceOnly.assessment().verdict, 'clean');
});
