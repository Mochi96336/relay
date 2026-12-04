import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { formatTimingValueMs } from '../public/timing-value.js';

const adapter = readFileSync(new URL('../public/timing-authority.js', import.meta.url), 'utf8');
const calibrationUi = readFileSync(new URL('../public/calibration-ui.js', import.meta.url), 'utf8');
const actionLanguage = readFileSync(new URL('../public/action-language.css', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../public/i18n.js', import.meta.url), 'utf8');

test('small applied timing values are presented without a deadband', () => {
  assert.equal(formatTimingValueMs(37), '+37 ms');
  assert.equal(formatTimingValueMs(-37), '-37 ms');
  assert.equal(formatTimingValueMs(1), '+1 ms');
  assert.equal(formatTimingValueMs(-1), '-1 ms');
  assert.equal(formatTimingValueMs(0), '0 ms');
});

test('timing formatter rejects missing and coerced values instead of inventing zero', () => {
  for (const value of [null, undefined, '', false, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(formatTimingValueMs(value), null);
  }
});

test('read-only timing adapter publishes only server-applied mixer timing', () => {
  assert.match(adapter, /message\?\.type !== 'source-status'/);
  assert.match(adapter, /appliedMicAdvanceMs/);
  assert.match(adapter, /type: 'source-status-request'/);
  assert.match(adapter, /const REFRESH_MS = 250/);
  assert.match(adapter, /setInterval\(requestSourceStatus, REFRESH_MS\)/);
  assert.match(adapter,
    /next\.addEventListener\('open',[\s\S]*followShown\(\);/,
    'an open authority socket must keep polling even when the current mix is idle');
  assert.match(adapter,
    /function followShown\(\) \{[\s\S]*?if \(valueShown\(\)\) \{[\s\S]*?requestSourceStatus\(\);\s*startRefresh\(\);/,
    'polling follows whether the value is shown, never whether the mix is active');
  assert.doesNotMatch(adapter, /if \(message\.active === true\) startRefresh\(\)|else stopRefresh\(\)/,
    'source activity must control the numeric value, not whether authority observation stays alive');
  assert.match(adapter, /publish\(false, null\)/,
    'reconnect must revoke numeric freshness instead of retaining stale truth');
  assert.doesNotMatch(adapter, /requestedMicAdvanceMs|robot-player-offset|source-seeked|provisional/,
    'normal timing authority must not reconstruct candidates or Robot observations');
});

test('calibration presenter changes the number only from timing-authority snapshots', () => {
  assert.match(calibrationUi, /formatTimingValueMs\(timingAuthority\.valueMs\)/);
  assert.match(calibrationUi, /relay-timing-authority/);
  assert.doesNotMatch(calibrationUi, /activeMicLagMs|micLagMs|requestedMicAdvanceMs|robot-player-offset|source-seeked|provisional/,
    'visible number must not consume calibration candidates or player observations');
  assert.match(calibrationUi, /window\.dispatchEvent\(new CustomEvent\('relay-start-timing-calibration'\)\)/,
    'Realign asks app.js for a calibration by event, not by clicking a hidden node');
  assert.doesNotMatch(calibrationUi, /getLocale/,
    'visible timing copy belongs to shared i18n rather than a private locale switch');
});

test('normal Live has no fine tune and timing copy has no singing restriction', () => {
  assert.doesNotMatch(actionLanguage, /\.more-timing/);
  assert.match(i18n, /'timing\.label': 'Timing'/);
  assert.match(i18n, /'timing\.label': '時間對齊'/);
  assert.match(i18n, /'timing\.realign': 'Realign'/);
  assert.match(i18n, /'timing\.realign': '重新對齊'/);
  assert.match(i18n, /'timing\.aligning': 'Aligning…'/);
  assert.match(i18n, /'timing\.aligning': '對齊中…'/);
  assert.match(i18n, /'timing\.unavailable': 'Unable to realign right now'/);
  assert.match(i18n, /'timing\.unavailable': '目前無法重新對齊'/);
  assert.doesNotMatch(i18n, /Don’t sing|Don't sing|先不要唱|不要出聲|停止唱歌/);
});

test('an enabled Realign without a value says why instead of a bare dash', () => {
  assert.match(calibrationUi, /setText\(calibrateStatus, pendingValueText\(\)\)/);
  assert.match(calibrationUi, /timing\.pending\.robotPosition/);
  assert.match(calibrationUi, /timing\.pending\.mixIdle/);
  for (const key of ['timing.pending.mixIdle', 'timing.pending.robotPosition']) {
    assert.equal((i18n.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g')) ?? []).length, 2, key);
  }
});
