import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const system = readFileSync(new URL('../public/system-details.js', import.meta.url), 'utf8');
const liveStatus = readFileSync(new URL('../public/live-status.js', import.meta.url), 'utf8');

function position(fragment: string) {
  const index = html.indexOf(fragment);
  assert.notEqual(index, -1, `expected index.html to contain ${fragment}`);
  return index;
}

test('System keeps compatibility equipment rows behind one product surface before Technical details', () => {
  assert.match(html, /href="\/system-details\.css"/);
  assert.match(html, /src="\/system-details\.js"/);

  // The existing Live owner still writes these compatibility nodes in this focused PR.
  for (const scope of ['relay', 'phones', 'robot', 'audio', 'timing', 'recording']) {
    assert.match(html, new RegExp(`class="system-item" data-system-scope="${scope}"`));
  }

  assert.match(html, /<section id="system-product" class="system-product" aria-live="polite">[\s\S]*?id="system-product-issues"[\s\S]*?<\/section>\s*<details id="diagnostics-panel"/);
  assert.doesNotMatch(system, /createElement\('section'\)/);

  const systemStart = position('id="system-panel"');
  const diagnosticsStart = position('id="diagnostics-panel"');
  assert.ok(systemStart < diagnosticsStart);
  assert.doesNotMatch(html.slice(systemStart, diagnosticsStart), /diagnostic-block/);
});

test('Technical details exposes Overview, Mic, Audio, Timing, Robot, and Raw progressively', () => {
  for (const tab of ['overview', 'mic', 'audio', 'timing', 'robot', 'raw']) {
    assert.match(html, new RegExp(`data-diagnostics-tab="${tab}"`));
    assert.match(html, new RegExp(`data-diagnostics-panel="${tab}"`));
  }
  // The room's people, Mic, song and Take live in Overview; a separate
  // Session tab only repeated them.
  assert.doesNotMatch(html, /data-diagnostics-tab="session"/);
  assert.match(html, /id="copy-diagnostics"/);
  assert.match(html, /id="diagnostics-raw"/);
});

test('ProductStatus stays live while readiness refresh belongs only to Technical details', () => {
  assert.match(system, /relay-product-status/);
  assert.match(system, /const READINESS_REFRESH_MS = 1_000/);
  // Shown means System is open and its Technical details fold is open: Done
  // closes System with the fold still open, and nobody sees it then.
  assert.match(system, /const diagnosticsShown = \(\) => systemPanel\.open && diagnosticsPanel\.open;/);
  assert.match(system, /function startReadinessRefresh\(\) \{\s*if \(!diagnosticsShown\(\)\) return;/);
  assert.match(system, /diagnosticsPanel\.addEventListener\('toggle', followDiagnostics\);\s*systemPanel\.addEventListener\('toggle', followDiagnostics\);/);
  assert.match(system, /setInterval\([\s\S]*?refreshReadiness\(\)[\s\S]*?READINESS_REFRESH_MS/);
  assert.match(system, /if \(readinessRefreshInFlight\) return latestReadiness/);
  assert.match(system, /fetchJson\(readyzUrl\(\)\)/);
  assert.match(system, /fetch\(url, \{ cache: 'no-store', signal: controller\.signal \}\)/);

  const eventStart = system.indexOf("window.addEventListener('relay-product-status'");
  const eventEnd = system.indexOf("window.addEventListener('beforeunload'", eventStart);
  assert.ok(eventStart >= 0 && eventEnd > eventStart);
  const productEvent = system.slice(eventStart, eventEnd);
  assert.match(productEvent, /latestProduct = event\.detail/);
  assert.match(productEvent, /renderProductSystem\(\)/);
  assert.doesNotMatch(productEvent, /startReadinessRefresh|connectDiagnostics|diagnosticsPanel\.open\s*=/);
});

test('Mic transport evidence is sampled from statusz only on the Technical details cadence', () => {
  assert.match(system, /import \{ describeMicTransport \} from '\.\/mic-diagnostics-model\.js'/);
  assert.match(system, /fetchJson\(statuszUrl\(\)\)/);
  const refreshStart = system.indexOf('async function refreshReadiness()');
  const refreshEnd = system.indexOf('function stopReadinessRefresh()', refreshStart);
  assert.ok(refreshStart >= 0 && refreshEnd > refreshStart);
  assert.match(system.slice(refreshStart, refreshEnd), /refreshStatusz\(\)/,
    'statusz rides the readiness refresh, which only runs while Technical details is open');
  assert.match(system, /statusz: latestStatusz \?\? null/, 'Copy diagnostics carries the Mic evidence');
  for (const tab of ['overview', 'mic', 'audio', 'timing', 'robot']) {
    assert.match(html, new RegExp(`id="diag-${tab}-ledger"`));
    assert.match(system, new RegExp(`renderLedger\\('diag-${tab}-ledger'`));
  }
});

test('legacy backing attention remains a compatibility projection outside normal System', () => {
  assert.match(liveStatus, /productIssueTitle\(issue, t\)/);

  assert.doesNotMatch(system, /product\.attention/);
  assert.match(system, /productIssueTitle\(issue, t\)/);
  assert.match(system, /detail\.textContent = causeCopy\(issue\?\.cause\)/);
});

test('L3 opens an evidence socket only while Technical details is open', () => {
  assert.match(system, /function connectDiagnostics\(\) \{\s*if \(!diagnosticsShown\(\)\) return;/);
  assert.match(system, /closeDiagnosticsSocket\(\)/);

  for (const request of [
    'product-status-request',
    'session-status-request',
    'source-status-request',
    'timing-calibration-status-request',
    'take-status-request',
    'youtube-timeline-request',
  ]) {
    assert.match(system, new RegExp(request));
  }
});

test('product issues stay in System instead of auto-opening Technical details', () => {
  const eventStart = system.indexOf("window.addEventListener('relay-product-status'");
  const eventEnd = system.indexOf("window.addEventListener('beforeunload'", eventStart);
  assert.ok(eventStart >= 0 && eventEnd > eventStart);
  const productEvent = system.slice(eventStart, eventEnd);

  assert.match(productEvent, /latestProduct = event\.detail/);
  assert.match(productEvent, /renderProductSystem\(\)/);
  assert.doesNotMatch(
    productEvent,
    /diagnosticsPanel\.open\s*=|startReadinessRefresh|connectDiagnostics|data-system-scope|item\.open/,
  );
  assert.doesNotMatch(system, /focusSystemScope|item\.open = true/);
});

test('Technical details ships diagnostics without retired development controls', () => {
  assert.match(html, />Technical details</);
  for (const retired of [
    'Development tools',
    'legacy-tools',
    'Robot / development source',
    'Open source',
    'start-sync-test',
    'stop-sync-test',
    'Legacy click sync test',
    'source.html',
  ]) {
    assert.equal(html.includes(retired), false);
  }
  assert.doesNotMatch(html, /id="monitor-gain"|id="start-monitor"|legacy-transport-controls/);
});
/**
 * The System panel showed `() => t('system.timing.recovering')` to the singer:
 * the label maps hold thunks so they re-read the active locale, and two of the
 * three readers assigned the thunk itself to `textContent`, which stringifies
 * the function source. The third called it, which is why only two lines were
 * wrong and the bug survived review.
 */
test('every localized label thunk is called before it reaches the DOM', () => {
  const thunkMaps = [...liveStatus.matchAll(/const (\w+) = \{[\s\S]*?\n {2}\};/g)]
    .filter(([body]) => /\(\) => t\(/.test(body))
    .map(([, name]) => name);
  assert.ok(thunkMaps.length > 0, 'expected live-status to hold localized label maps');

  for (const name of thunkMaps) {
    for (const [lookup] of liveStatus.matchAll(new RegExp(`${name}\\[[^\\]]+\\](\\?\\.\\(\\)|\\(\\))?`, 'g'))) {
      assert.match(
        lookup,
        /\)$/,
        `${name} is a map of thunks, so ${lookup} must be called, not rendered`,
      );
    }
  }
});

test('a failed readiness refresh shows readiness as unknown, not the last answer', () => {
  const refresh = system.slice(system.indexOf('async function refreshReadiness()'), system.indexOf('function stopReadinessRefresh()'));
  assert.match(refresh, /catch \{[\s\S]*?latestReadiness = null;[\s\S]*?renderDiagnostics\(\);/);
  // Nothing else keeps an older /readyz answer to fall back on.
  assert.doesNotMatch(system, /snapshots\.(set|get)\('readiness'/);
  const render = system.slice(system.indexOf('function renderDiagnostics()'));
  assert.match(render, /const readiness = latestReadiness;/);
});

test('a hung /statusz does not hold back readiness, and neither waits forever', () => {
  const refresh = system.slice(system.indexOf('async function refreshReadiness()'), system.indexOf('function stopReadinessRefresh()'));
  assert.doesNotMatch(refresh, /Promise\.all/, 'readiness is read as soon as /readyz answers');
  assert.match(refresh, /void refreshStatusz\(\);\s*if \(readinessRefreshInFlight\)/, 'statusz is asked even while a readiness request is out');
  const statusz = system.slice(system.indexOf('async function refreshStatusz()'), system.indexOf('async function refreshReadiness()'));
  assert.match(statusz, /if \(statuszRefreshInFlight\) return;/);
  assert.match(statusz, /renderDiagnostics\(\);/, 'its own answer is drawn when it comes');
  assert.match(system, /const REFRESH_TIMEOUT_MS = 3_000;/);
  assert.match(system, /setTimeout\(\(\) => controller\.abort\(\), REFRESH_TIMEOUT_MS\)/);
});

test('readiness follows /readyz while /statusz hangs, as replayed', async () => {
  const start = system.indexOf('  const REFRESH_TIMEOUT_MS');
  const end = system.indexOf('  function stopReadinessRefresh()');
  const calls: string[] = [];
  let releaseStatusz: () => void = () => {};
  const fetch = (url: string) => {
    calls.push(url);
    if (url === '/statusz') return new Promise((resolve) => { releaseStatusz = () => resolve({ json: async () => ({}) }); });
    return Promise.resolve({ json: async () => ({ ready: false }) });
  };
  const run = new Function('fetch', 'AbortController', 'setTimeout', 'clearTimeout', `
    let latestReadiness = { ready: true };
    let latestStatusz = null;
    let readinessRefreshInFlight = false;
    const readyzUrl = () => '/readyz';
    const statuszUrl = () => '/statusz';
    const renderDiagnostics = () => {};
    ${system.slice(start, end)}
    return { refreshReadiness, readiness: () => latestReadiness };
  `)(fetch, AbortController, () => 0, () => {});
  for (let i = 0; i < 5; i += 1) await run.refreshReadiness();
  assert.deepEqual(run.readiness(), { ready: false }, 'not the last ready:true');
  assert.equal(calls.filter((url) => url === '/statusz').length, 1, 'the hung /statusz is not asked again meanwhile');
  assert.equal(calls.filter((url) => url === '/readyz').length, 5);
  releaseStatusz();
});
