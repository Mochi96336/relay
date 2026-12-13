import assert from 'node:assert/strict';
import test, { describe } from 'node:test';

import {
  captureClippingSnapshot,
  captureInputClippingDetected,
  captureRecentInputClippingDetected,
  captureLevelSnapshot,
  captureVoiceProcessingActive,
  describeCaptureDevice,
  enforceUnprocessedCapture,
  readCaptureSettings,
} from '../public/capture-observability.js';

describe('capture observability', () => {

  test('exactly disables only browser voice processing proven controllable', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const track = {
      getSettings: () => ({
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: false,
      }),
      getCapabilities: () => ({
        echoCancellation: [true, false],
        noiseSuppression: [true],
        autoGainControl: [true, false],
      }),
      getConstraints: () => ({
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      }),
      applyConstraints: async (constraints: Record<string, unknown>) => {
        calls.push(constraints);
      },
    };
    const changed = await enforceUnprocessedCapture({ getAudioTracks: () => [track] });

    assert.equal(changed, true);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], {
      channelCount: 1,
      echoCancellation: { exact: false },
      noiseSuppression: false,
      autoGainControl: false,
    });
  });

  test('capture cleanup is fail-open when capabilities cannot prove false', async () => {
    let called = false;
    const changed = await enforceUnprocessedCapture({
      getAudioTracks: () => [{
        getSettings: () => ({ echoCancellation: true }),
        getCapabilities: () => ({ echoCancellation: [true] }),
        applyConstraints: async () => { called = true; },
      }],
    });
    assert.equal(changed, false);
    assert.equal(called, false);
  });

  test('capture cleanup keeps earlier successful exact constraints when a later one fails', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const track = {
      getSettings: () => ({
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: false,
      }),
      getCapabilities: () => ({
        echoCancellation: [true, false],
        noiseSuppression: [true, false],
      }),
      getConstraints: () => ({ channelCount: 1 }),
      applyConstraints: async (constraints: Record<string, unknown>) => {
        calls.push(constraints);
        if ('noiseSuppression' in constraints) throw new Error('not jointly available');
      },
    };
    const changed = await enforceUnprocessedCapture({ getAudioTracks: () => [track] });

    assert.equal(changed, true);
    assert.deepEqual(calls, [
      { channelCount: 1, echoCancellation: { exact: false } },
      {
        channelCount: 1,
        echoCancellation: { exact: false },
        noiseSuppression: { exact: false },
      },
    ]);
  });

  test('voice-processing warning is driven only by browser-applied true settings', () => {
    assert.equal(captureVoiceProcessingActive({
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      audioSessionType: 'play-and-record',
      inputLabel: null,
      device: null,
    }), false);
    assert.equal(captureVoiceProcessingActive({
      echoCancellation: false,
      noiseSuppression: true,
      autoGainControl: false,
      audioSessionType: null,
      inputLabel: null,
      device: null,
    }), true);
    assert.equal(captureVoiceProcessingActive({
      echoCancellation: null,
      noiseSuppression: null,
      autoGainControl: null,
      audioSessionType: null,
      inputLabel: null,
      device: null,
    }), false);
    assert.equal(captureVoiceProcessingActive(null), false);
  });

  test('reports the settings the browser actually applied', () => {
    const stream = {
      getAudioTracks: () => [{
        getSettings: () => ({
          echoCancellation: false,
          noiseSuppression: true,
          autoGainControl: false,
        }),
      }],
    };

    assert.deepEqual(readCaptureSettings(stream, { audioSession: { type: 'play-and-record' } }), {
      echoCancellation: false,
      noiseSuppression: true,
      autoGainControl: false,
      audioSessionType: 'play-and-record',
      inputLabel: null,
      device: null,
    });
  });

  test('keeps unsupported capture settings null instead of echoing requested constraints', () => {
    const stream = {
      getAudioTracks: () => [{
        getSettings: () => ({
          echoCancellation: 'unknown',
          noiseSuppression: undefined,
          autoGainControl: 0,
        }),
      }],
    };

    assert.deepEqual(readCaptureSettings(stream, {}), {
      echoCancellation: null,
      noiseSuppression: null,
      autoGainControl: null,
      audioSessionType: null,
      inputLabel: null,
      device: null,
    });
  });

  test('bounds browser-reported audio session type before telemetry', () => {
    const stream = {
      getAudioTracks: () => [{ getSettings: () => ({}) }],
    };

    assert.equal(
      readCaptureSettings(stream, { audioSession: { type: 'x'.repeat(65) } })?.audioSessionType,
      null,
    );
    assert.equal(
      readCaptureSettings(stream, { audioSession: { type: '' } })?.audioSessionType,
      null,
    );
  });

  test('names the microphone and the device behind the capture', () => {
    const stream = {
      getAudioTracks: () => [{ label: '  AirPods Pro  ', getSettings: () => ({}) }],
    };
    const settings = readCaptureSettings(stream, {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 '
        + '(KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
      maxTouchPoints: 5,
    });
    assert.equal(settings?.inputLabel, 'AirPods Pro');
    assert.equal(settings?.device, 'iPhone iOS 18.6 · Safari 26.0');

    const unnamed = { getAudioTracks: () => [{ label: '', getSettings: () => ({}) }] };
    assert.equal(readCaptureSettings(unnamed, {})?.inputLabel, null);
    const long = { getAudioTracks: () => [{ label: 'x'.repeat(100), getSettings: () => ({}) }] };
    assert.equal(readCaptureSettings(long, {})?.inputLabel?.length, 64);
  });

  test('describes common singer devices from the user agent', () => {
    const cases: Array<[string, number, string]> = [
      [
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) '
          + 'CriOS/129.0.6668.69 Mobile/15E148 Safari/604.1',
        5,
        'iPhone iOS 17.5 · Chrome 129',
      ],
      [
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) '
          + 'Mobile/15E148 Safari Line/14.15.0',
        5,
        'iPhone iOS 18.6 · LINE 14.15',
      ],
      [
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) '
          + 'Version/18.0 Safari/605.1.15',
        5,
        'iPad · Safari 18.0',
      ],
      [
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) '
          + 'Chrome/129.0.0.0 Safari/537.36',
        0,
        'Mac · Chrome 129',
      ],
      [
        'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) '
          + 'Chrome/129.0.0.0 Mobile Safari/537.36',
        5,
        'Android 10 · Chrome 129',
      ],
      [
        'Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) '
          + 'SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36',
        5,
        'Android 14 SM-S921B · Samsung Internet 25',
      ],
      [
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) '
          + 'Chrome/129.0.0.0 Safari/537.36 Edg/129.0.0.0',
        0,
        'Windows · Edge 129',
      ],
    ];
    for (const [userAgent, maxTouchPoints, expected] of cases) {
      assert.equal(describeCaptureDevice({ userAgent, maxTouchPoints }), expected);
    }

    assert.equal(describeCaptureDevice({ userAgent: 'odd-agent/1.0' }), 'odd-agent/1.0');
    assert.equal(describeCaptureDevice({ userAgent: 'x'.repeat(200) })?.length, 96);
    assert.equal(describeCaptureDevice({}), null);
    assert.equal(describeCaptureDevice(null), null);
  });

  test('fails closed when getSettings is unavailable or throws', () => {
    assert.equal(readCaptureSettings({ getAudioTracks: () => [{}] }, {}), null);
    assert.equal(readCaptureSettings({
      getAudioTracks: () => [{ getSettings: () => { throw new Error('unsupported'); } }],
    }, {}), null);
    assert.equal(readCaptureSettings(null, {}), null);
  });

  test('projects cumulative rail evidence and classifies only sustained rail runs', () => {
    assert.deepEqual(captureClippingSnapshot({
      railSamples: 12,
      maxConsecutiveRailSamples: 6,
    }), {
      railSamples: 12,
      maxConsecutiveRailSamples: 6,
    });
    assert.equal(captureInputClippingDetected({
      railSamples: 12,
      maxConsecutiveRailSamples: 3,
    }), false);
    assert.equal(captureInputClippingDetected({
      railSamples: 12,
      maxConsecutiveRailSamples: 4,
    }), true);

    assert.equal(captureClippingSnapshot({
      railSamples: 2,
      maxConsecutiveRailSamples: 3,
    }), null, 'a run cannot be longer than the cumulative rail count');
    assert.equal(captureClippingSnapshot({
      railSamples: -1,
      maxConsecutiveRailSamples: 0,
    }), null);
    assert.equal(captureClippingSnapshot({}), null);
    assert.equal(captureInputClippingDetected(null), false);
  });

  test('keeps recent clipping separate from the capture-lifetime maximum', () => {
    const clippedWindow = captureClippingSnapshot({
      railSamples: 12,
      maxConsecutiveRailSamples: 8,
      windowMaxConsecutiveRailSamples: 5,
    });
    assert.deepEqual(clippedWindow, {
      railSamples: 12,
      maxConsecutiveRailSamples: 8,
      windowMaxConsecutiveRailSamples: 5,
    });
    assert.equal(captureInputClippingDetected(clippedWindow), true);
    assert.equal(captureRecentInputClippingDetected(clippedWindow), true);

    const cleanWindow = captureClippingSnapshot({
      railSamples: 12,
      maxConsecutiveRailSamples: 8,
      windowMaxConsecutiveRailSamples: 0,
    });
    assert.ok(cleanWindow);
    assert.equal(captureInputClippingDetected(cleanWindow), true, 'local lifetime guidance stays sticky');
    assert.equal(captureRecentInputClippingDetected(cleanWindow), false, 'room health can clear after clean input');

    assert.equal(captureRecentInputClippingDetected({
      railSamples: 12,
      maxConsecutiveRailSamples: 8,
    }), false, 'legacy worklets do not invent recent clipping');
    assert.equal(captureClippingSnapshot({
      railSamples: 4,
      maxConsecutiveRailSamples: 4,
      windowMaxConsecutiveRailSamples: 5,
    }), null);
  });

  test('projects only physically valid finite worklet levels', () => {
    assert.deepEqual(captureLevelSnapshot({ peakDbfs: -18, rmsDbfs: -31 }), {
      peakDbfs: -18,
      rmsDbfs: -31,
    });
    assert.equal(captureLevelSnapshot({ peakDbfs: 1, rmsDbfs: -20 }), null);
    assert.equal(captureLevelSnapshot({ peakDbfs: -30, rmsDbfs: -20 }), null);
    assert.equal(captureLevelSnapshot({ peakDbfs: Number.NEGATIVE_INFINITY, rmsDbfs: -50 }), null);
    assert.equal(captureLevelSnapshot({ peakDbfs: '-18', rmsDbfs: '-31' }), null);
  });
});

test('the default output is named only when the browser says which one it is', async () => {
  const { readDefaultOutputLabel } = await import('../public/capture-observability.js');
  const listing = (devices: object[]) => ({ enumerateDevices: async () => devices as MediaDeviceInfo[] });
  assert.equal(await readDefaultOutputLabel(listing([
    { kind: 'audioinput', deviceId: 'default', label: 'Default - Microphone' },
    { kind: 'audiooutput', deviceId: 'a1', label: 'Speakers' },
    { kind: 'audiooutput', deviceId: 'default', label: 'Default - Headphones' },
  ])), 'Default - Headphones');
  assert.equal(await readDefaultOutputLabel(listing([{ kind: 'audiooutput', deviceId: 'a1', label: 'Speakers' }])), null);
  assert.equal(await readDefaultOutputLabel(listing([{ kind: 'audiooutput', deviceId: 'default', label: '' }])), null);
  assert.equal(await readDefaultOutputLabel({ enumerateDevices: async () => { throw new Error('denied'); } }), null);
  assert.equal(await readDefaultOutputLabel(undefined), null);
});
