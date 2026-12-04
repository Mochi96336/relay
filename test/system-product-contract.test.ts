import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { productIssueTitleKey } from '../public/product-issue-copy.js';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('normal System renders product issues without reconstructing diagnostics', () => {
  const system = read('public/system-details.js');
  const start = system.indexOf('function renderProductSystem()');
  const end = system.indexOf('function showCopy(', start);
  assert.ok(start >= 0 && end > start);

  const productSurface = system.slice(start, end);
  assert.match(productSurface, /product\.issues/);
  assert.match(system, /issue\?\.cause/);
  assert.match(system, /issue\?\.affects/);
  assert.match(system, /issue\?\.recovery/);
  assert.doesNotMatch(productSurface, /latestReadiness|readyz|components|WebSocket|\.attention/);
});

test('normal System product copy is owned by relayI18n while diagnostics own their copy', () => {
  const system = read('public/system-details.js');
  const liveCopy = read('public/live-i18n.js');
  const technicalStart = system.indexOf('function showCopy(');
  assert.ok(technicalStart >= 0);

  const productSurface = system.slice(0, technicalStart);
  const technicalDetails = system.slice(technicalStart);

  assert.match(system, /import '\.\/live-i18n\.js';/);
  assert.doesNotMatch(productSurface, /localeIsChinese|productCopy\(/,
    'normal System must not own a second bilingual product dictionary');
  assert.match(productSurface, /t\('system\.issue\.affects'\)/);
  assert.match(productSurface, /t\('system\.product\.connecting'\)/);
  assert.match(productSurface, /t\('system\.product\.normal'\)/);
  assert.match(productSurface, /t\('system\.product\.noProblems'\)/);
  assert.match(productSurface, /issueCauseKeys/);
  assert.match(productSurface, /issueRecoveryKeys/);

  for (const key of [
    'system.issue.cause.mic-audio-stalled',
    'system.issue.cause.mic-input-clipping',
    'system.issue.recovery.retry-mic',
    'system.issue.recovery.adjust-input',
    'system.issue.affects',
    'system.product.connecting',
    'system.product.normal',
    'system.product.noProblems',
  ]) {
    assert.equal((liveCopy.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g')) ?? []).length, 2, key);
  }

  assert.match(technicalDetails, /showCopy\(diagnosticsState, 'diag\.state\.openToRefresh'\)/);
  assert.match(technicalDetails, /showCopy\(copyButton, 'diag\.copy'\)/);
  assert.match(technicalDetails, /node\.dataset\.i18n = key;/,
    'a locale switch re-renders [data-i18n], so the attribute carries the live state');
  assert.doesNotMatch(technicalDetails, /(diagnosticsState|copyButton)\.textContent =/,
    'every state change goes through showCopy');
  assert.match(system, /registerMessages\?\.\(DIAGNOSTICS_MESSAGES\)/,
    'Technical details copy is registered from its own module');
  assert.doesNotMatch(technicalDetails, /system\.issue\.|system\.product\./,
    'Technical details must not consume normal product copy keys');
});

test('readiness and diagnostics run only while Technical details is shown', () => {
  const system = read('public/system-details.js');

  // Opening System alone starts nothing; closing System stops what its
  // Technical details fold started, even with the fold left open.
  assert.match(system, /const diagnosticsShown = \(\) => systemPanel\.open && diagnosticsPanel\.open;/);
  assert.match(system, /function startReadinessRefresh\(\) \{\s*if \(!diagnosticsShown\(\)\) return;/);

  const followStart = system.indexOf('const followDiagnostics = () => {');
  const followEnd = system.indexOf('\n  };', followStart);
  assert.ok(followStart >= 0 && followEnd > followStart);
  const follow = system.slice(followStart, followEnd);
  assert.match(follow, /if \(diagnosticsShown\(\)\) \{\s*startReadinessRefresh\(\);\s*connectDiagnostics\(\);\s*\} else \{\s*stopReadinessRefresh\(\);\s*closeDiagnosticsSocket\(\);/);
  assert.match(system, /diagnosticsPanel\.addEventListener\('toggle', followDiagnostics\)/);
  assert.match(system, /systemPanel\.addEventListener\('toggle', followDiagnostics\)/);
});

test('backend-shaped System rows are compatibility-only while product surface stays single-layer', () => {
  const system = read('public/system-details.js');
  const css = read('public/system-details.css');
  const html = read('public/index.html');

  assert.match(css, /\.system-item \{\s*display: none;/);
  assert.match(html, /<section id="system-product" class="system-product" aria-live="polite">[\s\S]*?id="system-product-issues"[\s\S]*?<\/section>\s*<details id="diagnostics-panel"/);
  assert.doesNotMatch(system, /createElement\('section'\)/);
  assert.doesNotMatch(system, /renderL2|focusSystemScope|system-relay-detail/);

  // Compatibility nodes remain available to the existing Live owner for this focused PR.
  assert.match(html, /id="system-relay"/);
  assert.match(html, /id="system-recording"/);
});

test('Technical details retains raw operational evidence as a separate developer surface', () => {
  const system = read('public/system-details.js');
  const html = read('public/index.html');
  const css = read('public/system-details.css');

  assert.match(system, /`\/readyz\$\{query \? `\?\$\{query\}` : ''\}`/);
  assert.match(system, /new WebSocket\(wsUrl\(\)\)/);
  assert.match(system, /rawNode\.textContent = JSON\.stringify/);
  assert.match(html, /id="diagnostics-panel"/);
  assert.match(html, />Technical details</);
  assert.match(css, /\.diagnostics-panel > summary \{[\s\S]*?min-height: 44px;/);
});

test('retry-mic recovery becomes a self-owner user-gesture action without widening other recoveries', () => {
  const system = read('public/system-details.js');
  const liveCopy = read('public/live-i18n.js');
  const css = read('public/system-details.css');
  const app = read('public/app.js');
  const listen = read('public/listen.js');
  const youtubeSync = read('public/youtube-sync.js');

  assert.match(
    system,
    /function canRetryMicHere\(issue\)[\s\S]*issue\?\.recovery === 'retry-mic'[\s\S]*latestProduct\?\.room\?\.mic\?\.ownerId === participantId/,
    'Retry Mic must be actionable only on the device that authoritatively owns the Mic',
  );
  assert.match(
    system,
    /retryMic\.addEventListener\('click',[\s\S]*dispatchEvent\(new CustomEvent\('relay-retry-microphone'\)\)/,
    'the recovery action must use a dedicated self-recovery user gesture',
  );
  assert.match(
    app,
    /relay-retry-microphone'[\s\S]*requestPublisherStart\(null, \{ preserveMicOwnership: true \}\)/,
    'self retry must preserve room Mic ownership while replacing the local capture',
  );
  assert.match(
    app,
    /stop\(\{ releaseMic: !preserveMicOwnership \}\)/,
    'ordinary Mic starts and self retry must share one lifecycle with explicit ownership semantics',
  );
  assert.match(
    listen,
    /relay-retry-microphone'[\s\S]*claimMicrophoneAudio\(true\)/,
    'Retry Mic must still synchronously claim the iOS play-and-record AudioSession',
  );
  assert.doesNotMatch(
    youtubeSync,
    /relay-retry-microphone/,
    'capture recovery must not mint a new playback Mic intent or move Song playback between tabs',
  );
  assert.doesNotMatch(
    system,
    /issue\?\.recovery === '(?:automatic|adjust-input|retry-recording|recalibrate|host-service)'[\s\S]{0,240}createElement\('button'\)/,
    'this focused recovery action must not turn unrelated guidance into buttons',
  );
  assert.equal(
    (liveCopy.match(/'system\.issue\.action\.retry-mic':/g) ?? []).length,
    2,
    'Retry Mic action copy must exist in both supported Live locales',
  );
  assert.equal(
    productIssueTitleKey({ code: 'mic-input-clipping', cause: 'mic-input-clipping' }),
    'system.attention.mic-input-clipping',
    'Mic clipping must have a normal System title',
  );
  assert.match(
    system,
    /'mic-input-clipping': 'system\.issue\.cause\.mic-input-clipping'/,
    'Mic clipping must explain the pre-gain failure',
  );
  assert.match(
    system,
    /'adjust-input': 'system\.issue\.recovery\.adjust-input'/,
    'Mic clipping recovery must tell the singer to adjust physical input',
  );
  assert.match(css, /\.system-issue-retry-mic \{[\s\S]*min-height: 44px;/);
});
