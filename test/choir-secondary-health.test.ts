import assert from 'node:assert/strict';
import test from 'node:test';

import { parseSecondaryMicHealth } from '../src/choir-secondary-health.js';
import { productIssueTitle } from '../public/product-issue-copy.js';

const report = {
  generation: 7,
  capture: { echoCancellation: false, noiseSuppression: false, autoGainControl: false,
    audioSessionType: null, inputLabel: 'iPhone Microphone', device: 'iPhone' },
  captureLevel: { peakDbfs: -6, rmsDbfs: -20 },
  captureClippingRecent: false,
  captureNarrowbandHz: null,
};

test("B's report is read field by field, and anything malformed is refused whole", () => {
  assert.deepEqual(parseSecondaryMicHealth(report), {
    generation: 7, capture: report.capture, captureLevel: report.captureLevel, inputClipping: false, narrowbandHz: null,
    recoveries: 0, lastRecoveryReason: null,
  });
  assert.deepEqual(
    [parseSecondaryMicHealth({ ...report, recoveries: 2, lastRecoveryReason: 'input-device-changed' })]
      .map((h) => h && [h.recoveries, h.lastRecoveryReason]),
    [[2, 'input-device-changed']],
  );
  assert.equal(parseSecondaryMicHealth({ ...report, captureNarrowbandHz: 8_000 })?.narrowbandHz, 8_000);
  assert.equal(parseSecondaryMicHealth({ ...report, capture: null, captureLevel: null })?.capture, null,
    'a page without settings or a level yet still reports');
  for (const bad of [
    { generation: -1 }, { generation: '7' }, { captureClippingRecent: 'yes' }, { captureClippingRecent: undefined },
    { captureNarrowbandHz: 8_000.5 }, { captureNarrowbandHz: 500 }, { recoveries: -1 }, { recoveries: 1.5 },
    { lastRecoveryReason: 7 }, { lastRecoveryReason: 'x'.repeat(81) }, { capture: 'phone' }, { captureLevel: { peakDbfs: 'loud' } },
  ]) {
    assert.equal(parseSecondaryMicHealth({ ...report, ...bad }), null, JSON.stringify(bad));
  }
});

test("the second Mic's issues are titled as the second Mic's", () => {
  const t = (key: string, vars: Record<string, unknown> = {}) => key === 'system.issue.secondary' ? `B: ${vars.title}` : key;
  assert.equal(productIssueTitle({ code: 'mic-narrowband', cause: 'mic-narrowband' }, t), 'system.attention.mic-narrowband');
  assert.equal(productIssueTitle({ code: 'mic-narrowband', cause: 'mic-narrowband', subject: 'secondary' }, t),
    'B: system.attention.mic-narrowband');
});
