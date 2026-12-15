import './live-i18n.js';
import { productIssueTitle } from './product-issue-copy.js';
import { sendParticipantAuthentication } from './participant-auth.js';
import { DIAGNOSTICS_MESSAGES } from './diagnostics-copy.js';
import {
  describeAudio,
  describeOverview,
  describeRobot,
  describeTiming,
} from './diagnostics-model.js';
import { describeAdjustments, describePastAdjustments } from './adjustment-diagnostics-model.js';
import { describeDuetMic, describeDuetTiming } from './duet-diagnostics-model.js';
import { describeListeners } from './listener-diagnostics-model.js';
import { describeMicTransport } from './mic-diagnostics-model.js';
import { wsUrl } from './ws-url.js';
await window.relayIdentityReady;

window.relayI18n?.registerMessages?.(DIAGNOSTICS_MESSAGES);

const t = (key, vars) => window.relayI18n?.t(key, vars) ?? key;
const systemPanel = document.querySelector('#system-panel');
const healthyNode = document.querySelector('#system-product .system-healthy');
const healthyTitle = document.querySelector('#system-healthy-title');
const healthyDetail = document.querySelector('#system-healthy-detail');
const issuesNode = document.querySelector('#system-product-issues');
const diagnosticsPanel = document.querySelector('#diagnostics-panel');
const diagnosticsState = document.querySelector('#diagnostics-state');
const copyButton = document.querySelector('#copy-diagnostics');
const rawNode = document.querySelector('#diagnostics-raw');

if (
  systemPanel && healthyNode && healthyTitle && healthyDetail && issuesNode
  && diagnosticsPanel && diagnosticsState && copyButton && rawNode
) {
  const READINESS_REFRESH_MS = 1_000;
  // Technical details is folded inside System. Done closes System and leaves
  // the fold open, so the fold alone does not say whether anyone can see it.
  const diagnosticsShown = () => systemPanel.open && diagnosticsPanel.open;
  let latestProduct = null;
  let latestReadiness = null;
  let latestStatusz = null;
  let readinessRefreshTimer = null;
  let readinessRefreshInFlight = false;
  let diagnosticsSocket = null;
  let diagnosticsReconnect = null;
  const snapshots = new Map();

  function rememberPlaybackDiagnostics(detail) {
    if (!detail || typeof detail !== 'object') return;
    snapshots.set('playback-client', detail);
    if (detail.kind === 'telemetry-rejected') {
      snapshots.set('playback-client-last-rejection', detail);
    }
  }

  rememberPlaybackDiagnostics(window.relayPlaybackDiagnostics);

  const issueCauseKeys = {
    'backing-not-ready': 'system.issue.cause.backing-not-ready',
    'backing-unavailable': 'system.issue.cause.backing-unavailable',
    'backing-stalled': 'system.issue.cause.backing-stalled',
    'backing-route-mismatch': 'system.issue.cause.backing-route-mismatch',
    'robot-source-unavailable': 'system.issue.cause.robot-source-unavailable',
    'robot-video-unplayable': 'system.issue.cause.robot-video-unplayable',
    'song-clock-unavailable': 'system.issue.cause.song-clock-unavailable',
    'mic-transport-disconnected': 'system.issue.cause.mic-transport-disconnected',
    'mic-audio-stalled': 'system.issue.cause.mic-audio-stalled',
    'mic-audio-intermittent': 'system.issue.cause.mic-audio-intermittent',
    'mic-timeline-behind': 'system.issue.cause.mic-timeline-behind',
    'mic-uplink-delayed': 'system.issue.cause.mic-uplink-delayed',
    'mic-input-clipping': 'system.issue.cause.mic-input-clipping',
    'mic-too-loud': 'system.issue.cause.mic-too-loud',
    'mic-too-quiet': 'system.issue.cause.mic-too-quiet',
    'mic-narrowband': 'system.issue.cause.mic-narrowband',
    'duet-secondary-quieter': 'system.issue.cause.duet-secondary-quieter',
    'duet-secondary-louder': 'system.issue.cause.duet-secondary-louder',
    'timing-calibrating': 'system.issue.cause.timing-calibrating',
    'timing-fallback': 'system.issue.cause.timing-fallback',
    'timing-probe-unheard': 'system.issue.cause.timing-probe-unheard',
    'timing-stale': 'system.issue.cause.timing-stale',
    'timing-clamped': 'system.issue.cause.timing-clamped',
    'mic-frontier-lagging': 'system.issue.cause.mic-frontier-lagging',
    'recording-failed': 'system.issue.cause.recording-failed',
  };

  const issueRecoveryKeys = {
    automatic: 'system.issue.recovery.automatic',
    'check-playback': 'system.issue.recovery.check-playback',
    'retry-mic': 'system.issue.recovery.retry-mic',
    'adjust-input': 'system.issue.recovery.adjust-input',
    'lower-mic-gain': 'system.issue.recovery.lower-mic-gain',
    'raise-mic-gain': 'system.issue.recovery.raise-mic-gain',
    'retry-recording': 'system.issue.recovery.retry-recording',
    recalibrate: 'system.issue.recovery.recalibrate',
    'recalibrate-after-take': 'system.issue.recovery.recalibrate-after-take',
    'recalibrate-speaker': 'system.issue.recovery.recalibrate-speaker',
    'host-service': 'system.issue.recovery.host-service',
    'change-song': 'system.issue.recovery.change-song',
    'raise-secondary-gain': 'system.issue.recovery.raise-secondary-gain',
    'lower-secondary-gain': 'system.issue.recovery.lower-secondary-gain',
  };

  function causeCopy(cause) {
    const key = issueCauseKeys[cause];
    return key ? t(key) : '';
  }

  function recoveryCopy(recovery) {
    const key = issueRecoveryKeys[recovery];
    return key ? t(key) : '';
  }

  function impactLabel(impact) {
    if (impact === 'song') return t('song.label');
    if (impact === 'voice') return t('voice.label');
    if (impact === 'recording') return t('system.recording');
    if (impact === 'timing') return t('system.timing');
    return impact;
  }

  function canRetryMicHere(issue) {
    const participantId = typeof window.relayParticipantId === 'string'
      ? window.relayParticipantId
      : null;
    return issue?.recovery === 'retry-mic'
      && participantId !== null
      && latestProduct?.room?.mic?.ownerId === participantId;
  }

  function issueCard(issue) {
    const card = document.createElement('article');
    card.className = 'system-issue';
    card.dataset.severity = issue?.severity === 'critical' ? 'critical' : 'warning';

    const heading = document.createElement('strong');
    heading.textContent = productIssueTitle(issue, t);

    const detail = document.createElement('p');
    detail.textContent = causeCopy(issue?.cause);

    const meta = document.createElement('div');
    meta.className = 'system-issue-meta';
    const affects = Array.isArray(issue?.affects)
      ? issue.affects.map(impactLabel).filter(Boolean)
      : [];
    const affected = document.createElement('span');
    affected.textContent = affects.length > 0
      ? `${t('system.issue.affects')}：${affects.join(' · ')}`
      : '';
    const recovery = document.createElement('span');
    recovery.className = 'system-issue-recovery';
    recovery.textContent = recoveryCopy(issue?.recovery);
    meta.append(affected, recovery);

    if (canRetryMicHere(issue)) {
      const retryMic = document.createElement('button');
      retryMic.type = 'button';
      retryMic.className = 'system-issue-retry-mic text-action';
      retryMic.textContent = t('system.issue.action.retry-mic');
      retryMic.addEventListener('click', () => {
        // This stays a real user gesture. listen.js claims iOS play-and-record
        // synchronously before app.js replaces the old stream through the
        // ordinary Mic lifecycle.
        window.dispatchEvent(new CustomEvent('relay-retry-microphone'));
      });
      meta.append(retryMic);
    }

    card.append(heading, detail, meta);
    return card;
  }

  function renderProductSystem() {
    const product = latestProduct;
    if (!product) {
      healthyNode.hidden = false;
      healthyTitle.textContent = t('system.product.connecting');
      healthyDetail.textContent = '';
      issuesNode.replaceChildren();
      return;
    }

    const issues = Array.isArray(product.issues) ? product.issues : [];
    if (issues.length === 0) {
      healthyNode.hidden = false;
      healthyTitle.textContent = t('system.product.normal');
      healthyDetail.textContent = t('system.product.noProblems');
      issuesNode.replaceChildren();
      return;
    }

    healthyNode.hidden = true;
    issuesNode.replaceChildren(...issues.map(issueCard));
  }

  /**
   * Shows a copy key on a node the locale switch also rewrites. i18n's
   * applyStatic() re-renders every [data-i18n] from the attribute, so the
   * attribute has to carry the current state, not the markup's initial one.
   */
  function showCopy(node, key) {
    node.dataset.i18n = key;
    node.textContent = t(key);
  }

  /** One described row: a value, an optional plain-language note and a tone. */
  function describedValue(node, described) {
    const value = document.createElement('span');
    value.className = 'diagnostic-value';
    value.textContent = described.value ?? '—';
    const parts = [value];
    if (described.note) {
      const note = document.createElement('span');
      note.className = 'diagnostic-note';
      note.textContent = described.note;
      parts.push(note);
    }
    node.dataset.tone = described.tone ?? 'neutral';
    node.replaceChildren(...parts);
  }

  /** Technical details renders every tab the same way: model rows into a ledger. */
  function renderLedger(id, rows) {
    const ledger = typeof id === 'string' ? document.querySelector(`#${id}`) : id;
    if (!ledger) return;
    ledger.replaceChildren(...rows.map((described) => {
      const pair = document.createElement('div');
      pair.className = 'diagnostic-pair';
      pair.dataset.row = described.key;
      const label = document.createElement('dt');
      label.textContent = described.label;
      const value = document.createElement('dd');
      describedValue(value, described);
      pair.append(label, value);
      return pair;
    }));
  }

  function renderListeners(session) {
    const container = document.querySelector('#diag-listeners');
    if (!container) return;
    const groups = describeListeners({ statusz: latestStatusz, session, selfId: window.relayParticipantId }, t);
    // The totals note explains rows in the receiver cards; with no card it explains nothing.
    const cumulative = document.querySelector('#diag-listeners-cumulative');
    if (cumulative) cumulative.hidden = !groups?.length;
    if (!groups?.length) {
      const note = document.createElement('p');
      note.className = 'diagnostics-intro';
      note.textContent = t(groups === null ? 'diag.listen.unavailable' : 'diag.listen.none');
      container.replaceChildren(note);
      return;
    }
    const retained = new Set();
    for (const group of groups) {
      let fold = [...container.children].find(node => node.dataset.listener === group.id);
      if (!fold) {
        fold = document.createElement('details');
        fold.className = 'diagnostics-advanced';
        fold.dataset.listener = group.id;
        const summary = document.createElement('summary');
        summary.className = 'diagnostics-subheading';
        const ledger = document.createElement('dl');
        ledger.className = 'diagnostic-ledger';
        fold.append(summary, ledger);
        container.append(fold);
      }
      fold.firstElementChild.textContent = `${group.title} · ${group.summary}`;
      renderLedger(fold.lastElementChild, group.rows);
      retained.add(fold);
    }
    for (const node of [...container.children]) if (!retained.has(node)) node.remove();
  }

  /**
   * The second Mic's block on one tab: hidden in a solo room, so the tab reads
   * exactly as before; otherwise a heading and its rows, the finer ones last.
   * A few rows read better open than behind a fold.
   */
  function renderDuetBlock(prefix, described) {
    const block = document.querySelector(`#${prefix}`);
    if (!block) return;
    block.hidden = !described;
    if (!described) return;
    const heading = document.querySelector(`#${prefix}-heading`);
    if (heading) heading.textContent = described.title;
    renderLedger(`${prefix}-ledger`, described.rows);
    renderLedger(`${prefix}-advanced`, described.advanced);
  }

  function renderAdjustments(facts) {
    renderLedger('diag-adjust-ledger', describeAdjustments(facts, t));
    const past = describePastAdjustments(facts, t);
    const fold = document.querySelector('#diag-adjust-past');
    if (fold) fold.hidden = past.length === 0;
    renderLedger('diag-adjust-past-ledger', past);
  }

  function renderDuet(facts) {
    const mic = describeDuetMic(facts, t);
    // With two Mics the main Mic's rows need a name too.
    const mainHeading = document.querySelector('#diag-mic-main-heading');
    if (mainHeading) {
      mainHeading.hidden = !mic;
      mainHeading.textContent = mic ? mic.mainTitle : '';
    }
    renderDuetBlock('diag-duet-mic', mic);
    renderDuetBlock('diag-duet-timing', describeDuetTiming(facts, t));
  }

  function readyzUrl() {
    const source = new URLSearchParams(location.search);
    const params = new URLSearchParams();
    const key = source.get('key');
    if (key) params.set('key', key);
    const query = params.toString();
    return `/readyz${query ? `?${query}` : ''}`;
  }

  function statuszUrl() {
    return readyzUrl().replace('/readyz', '/statusz');
  }

  // /readyz and /statusz are asked on the same cadence but answer apart: one
  // that hangs must not hold the other's answer back, and neither waits
  // longer than this before it reads as unknown.
  const REFRESH_TIMEOUT_MS = 3_000;
  let statuszRefreshInFlight = false;

  async function fetchJson(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REFRESH_TIMEOUT_MS);
    try {
      const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Mic transport evidence lives on /statusz, not in any pushed message: it
   * is counters and windows that only make sense sampled while someone is
   * looking. Refreshed on the readiness cadence, only while Technical details
   * is open.
   */
  async function refreshStatusz() {
    if (statuszRefreshInFlight) return;
    statuszRefreshInFlight = true;
    try {
      latestStatusz = await fetchJson(statuszUrl());
    } catch {
      latestStatusz = null;
    } finally {
      statuszRefreshInFlight = false;
    }
    renderDiagnostics();
  }

  async function refreshReadiness() {
    void refreshStatusz();
    if (readinessRefreshInFlight) return latestReadiness;
    readinessRefreshInFlight = true;
    try {
      const payload = await fetchJson(readyzUrl());
      latestReadiness = payload;
      renderDiagnostics();
      return payload;
    } catch {
      // The last answer is not the Relay's state now: say unknown, and copy none.
      latestReadiness = null;
      renderDiagnostics();
      return null;
    } finally {
      readinessRefreshInFlight = false;
    }
  }

  function stopReadinessRefresh() {
    if (readinessRefreshTimer) clearInterval(readinessRefreshTimer);
    readinessRefreshTimer = null;
  }

  function startReadinessRefresh() {
    if (!diagnosticsShown()) return;
    void refreshReadiness();
    if (readinessRefreshTimer) return;
    readinessRefreshTimer = setInterval(() => {
      if (!diagnosticsShown()) {
        stopReadinessRefresh();
        return;
      }
      void refreshReadiness();
    }, READINESS_REFRESH_MS);
  }

  // The snapshots renderDiagnostics reads from this socket; without a
  // subscription Relay sends it every broadcast, room song status included.
  const DIAGNOSTICS_BROADCAST_TYPES = [
    'product-status',
    'session-status',
    'source-status',
    'timing-calibration-status',
    'take-status',
    'youtube-timeline-status',
  ];

  function requestDiagnostics(socket) {
    socket.send(JSON.stringify({ type: 'broadcast-subscribe', types: DIAGNOSTICS_BROADCAST_TYPES }));
    for (const type of [
      'product-status-request',
      'session-status-request',
      'source-status-request',
      'timing-calibration-status-request',
      'take-status-request',
      'youtube-timeline-request',
    ]) {
      socket.send(JSON.stringify({ type }));
    }
  }

  function scheduleDiagnosticsReconnect() {
    if (!diagnosticsShown() || diagnosticsReconnect) return;
    diagnosticsReconnect = setTimeout(() => {
      diagnosticsReconnect = null;
      connectDiagnostics();
    }, 1_000);
  }

  function closeDiagnosticsSocket() {
    if (diagnosticsReconnect) clearTimeout(diagnosticsReconnect);
    diagnosticsReconnect = null;
    const socket = diagnosticsSocket;
    diagnosticsSocket = null;
    if (socket) {
      try { socket.close(); } catch {}
    }
    showCopy(diagnosticsState, 'diag.state.openToRefresh');
  }

  function connectDiagnostics() {
    if (!diagnosticsShown()) return;
    if (
      diagnosticsSocket?.readyState === WebSocket.OPEN
      || diagnosticsSocket?.readyState === WebSocket.CONNECTING
    ) return;

    showCopy(diagnosticsState, 'diag.state.refreshing');
    const socket = new WebSocket(wsUrl());
    diagnosticsSocket = socket;

    socket.addEventListener('open', () => {
      if (diagnosticsSocket !== socket) return;
      showCopy(diagnosticsState, 'diag.state.connected');
      sendParticipantAuthentication(socket);
      requestDiagnostics(socket);
    });

    socket.addEventListener('message', (event) => {
      if (diagnosticsSocket !== socket || typeof event.data !== 'string') return;
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (!message?.type || typeof message.type !== 'string') return;
      snapshots.set(message.type, message);
      if (message.type === 'product-status') {
        latestProduct = message;
        renderProductSystem();
      }
      renderDiagnostics();
    });

    socket.addEventListener('close', () => {
      if (diagnosticsSocket !== socket) return;
      diagnosticsSocket = null;
      showCopy(diagnosticsState, diagnosticsShown() ? 'diag.state.reconnecting' : 'diag.state.openToRefresh');
      scheduleDiagnosticsReconnect();
    });
    socket.addEventListener('error', () => {
      try { socket.close(); } catch {}
    });
  }

  function renderDiagnostics() {
    const product = latestProduct ?? snapshots.get('product-status');
    const readiness = latestReadiness;
    const session = snapshots.get('session-status');
    const source = snapshots.get('source-status');
    const timing = snapshots.get('timing-calibration-status');
    const take = snapshots.get('take-status');
    const timeline = snapshots.get('youtube-timeline-status');
    const playbackClient = snapshots.get('playback-client');
    const playbackClientLastRejection = snapshots.get('playback-client-last-rejection');
    const facts = { product, readiness, source, timing, timeline, statusz: latestStatusz };

    const lyrics = window.relayLyricsDiagnostics;
    const overview = describeOverview(facts, t);
    if (lyrics?.videoId) {
      overview.push({
        key: 'lyrics',
        label: t('diag.lyrics.label'),
        value: t('diag.lyrics.' + lyrics.state),
        note: lyrics.state === 'failed' && lyrics.httpStatus !== null ? 'HTTP ' + lyrics.httpStatus : '',
      });
    }
    renderLedger('diag-overview-ledger', overview);
    renderLedger('diag-mic-ledger', describeMicTransport(latestStatusz, t));
    renderLedger('diag-audio-ledger', describeAudio(facts, t));
    renderAdjustments(facts);
    renderListeners(session);
    renderDuet(facts);
    const timingRows = describeTiming(facts, t);
    const timingSummary = new Set(['alignment', 'method', 'offset', 'formula', 'fineTune']);
    const youtubeRows = new Set(['youtubeRate', 'robotDelta']);
    renderLedger('diag-timing-ledger', timingRows.filter((row) => timingSummary.has(row.key)));
    renderLedger('diag-youtube-ledger', timingRows.filter((row) => youtubeRows.has(row.key)
      || (!timeline && row.key === 'clock')));
    // The existing Audio comparison fold owns calibration detail. Its current /
    // target and live Boot rows already exist, so do not duplicate those here.
    renderLedger('diag-shadow-ledger', timingRows.filter((row) => row.key === 'shadow'));
    renderLedger('diag-robot-ledger', describeRobot(facts, t));

    rawNode.textContent = JSON.stringify({
      product: product ?? null,
      readiness: readiness ?? null,
      session: session ?? null,
      source: source ?? null,
      timing: timing ?? null,
      take: take ?? null,
      timeline: timeline ?? null,
      playbackClient: playbackClient ?? null,
      playbackClientLastRejection: playbackClientLastRejection ?? null,
      statusz: latestStatusz ?? null,
      lyrics: lyrics?.videoId ? lyrics : null,
    }, null, 2);
  }

  // Polling and the diagnostics socket run only while the details are shown;
  // opening them again fetches the latest at once.
  const followDiagnostics = () => {
    if (diagnosticsShown()) {
      startReadinessRefresh();
      connectDiagnostics();
    } else {
      stopReadinessRefresh();
      closeDiagnosticsSocket();
    }
  };
  diagnosticsPanel.addEventListener('toggle', followDiagnostics);
  systemPanel.addEventListener('toggle', followDiagnostics);

  const tabs = [...diagnosticsPanel.querySelectorAll('[data-diagnostics-tab]')];
  const panels = [...diagnosticsPanel.querySelectorAll('[data-diagnostics-panel]')];

  function selectTab(button) {
    for (const candidate of tabs) {
      const selected = candidate === button;
      candidate.setAttribute('aria-selected', String(selected));
      candidate.tabIndex = selected ? 0 : -1;
    }
    for (const panel of panels) {
      panel.hidden = panel.id !== button.getAttribute('aria-controls');
    }
  }

  tabs.forEach((button, index) => {
    button.addEventListener('click', () => selectTab(button));
    button.addEventListener('keydown', (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      let nextIndex;
      switch (event.key) {
        case 'ArrowLeft': nextIndex = (index + tabs.length - 1) % tabs.length; break;
        case 'ArrowRight': nextIndex = (index + 1) % tabs.length; break;
        case 'Home': nextIndex = 0; break;
        case 'End': nextIndex = tabs.length - 1; break;
        default: return;
      }
      event.preventDefault();
      const next = tabs[nextIndex];
      selectTab(next);
      next.focus();
    });
  });

  copyButton.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(rawNode.textContent || '{}');
      showCopy(copyButton, 'diag.copied');
    } catch {
      showCopy(copyButton, 'diag.copyFailed');
    }
    setTimeout(() => { showCopy(copyButton, 'diag.copy'); }, 1_400);
  });

  window.addEventListener('relay-locale-changed', () => {
    renderProductSystem();
    renderDiagnostics();
  });

  window.addEventListener('relay-product-status', (event) => {
    latestProduct = event.detail;
    snapshots.set('product-status', event.detail);
    renderProductSystem();
    renderDiagnostics();
  });

  window.addEventListener('relay:playback-diagnostics', (event) => {
    rememberPlaybackDiagnostics(event.detail);
    renderDiagnostics();
  });

  window.addEventListener('relay:lyrics-diagnostics', renderDiagnostics);

  window.addEventListener('beforeunload', () => {
    stopReadinessRefresh();
    closeDiagnosticsSocket();
  }, { once: true });

  renderProductSystem();
  renderDiagnostics();
}
