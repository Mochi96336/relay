import './live-i18n.js';
import { groupHistory, historyFromStatus } from './take-history-model.js';
import { takeTimeLabels } from './take-history-labels.js';
import { mountMediaTransport } from './media-transport.js';
import { formatDuration } from './time-format.js';

const root = document.querySelector('#last-take');
const recentButton = document.querySelector('#last-take-toggle');
const review = document.querySelector('#last-take-review');
const recordingPlayer = document.querySelector('#recording-player');
const recordingDownload = document.querySelector('#download-recording');
// The recording plays through its <audio> with no browser controls: its
// controls are the transport every sound on this phone uses
// (media-transport.js), its waveform read by the Relay from the Take's WAV.
const transport = document.querySelector('#take-transport');
const playButton = document.querySelector('#take-play');
const t = (key, vars) => window.relayI18n?.t(key, vars) ?? key;

function intlLocale() {
  return window.relayI18n?.getLocale?.() === 'zh-Hant' ? 'zh-TW' : 'en';
}

function formatRecordedAt(endedAtMs) {
  const value = Number(endedAtMs);
  if (!Number.isFinite(value)) return t('takeHistory.unknownTime');
  const date = new Date(value);
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  return recordedAtFormat(intlLocale(), sameDay).format(date);
}

// One formatter per locale and day form: building one per Take cost a
// 100-Take history about 20 ms on every snapshot.
const recordedAtFormats = new Map();
function recordedAtFormat(locale, sameDay) {
  const key = `${locale}|${sameDay}`;
  let format = recordedAtFormats.get(key);
  if (!format) {
    // To the second: two short Takes in one minute must not read the same.
    format = new Intl.DateTimeFormat(locale, sameDay
      ? { hour: '2-digit', minute: '2-digit', second: '2-digit' }
      : { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    recordedAtFormats.set(key, format);
  }
  return format;
}


function takeCount(count) {
  return t(count === 1 ? 'takeHistory.count.one' : 'takeHistory.count.many', { count });
}

// A song Take recorded while no one held the Mic is the song alone; say so
// beside its length, the one thing that sets it apart from a sung Take of that
// song. A Take with neither a song nor a Mic has no song to name.
function takeMeta(entry) {
  const duration = formatDuration(entry.artifact.durationMs);
  const hasSong = Boolean(entry.songVideoId) || typeof entry.localFileTitle === 'string';
  return entry.voiced === false && hasSong ? `${duration} · ${t('takeHistory.songOnly')}` : duration;
}

function shortTakeId(takeId) {
  return typeof takeId === 'string' ? takeId.slice(0, 8) : 'take';
}

function artifactUrl(relativeUrl) {
  const url = new URL(relativeUrl, location.origin);
  const key = new URLSearchParams(location.search).get('key');
  if (key) url.searchParams.set('key', key);
  return url.toString();
}

function dispatchReviewPlayback(active) {
  window.dispatchEvent(new CustomEvent('relay-take-review-playback', {
    detail: { active: active === true },
  }));
}

function createHistoryPanel(reviewNode) {
  const panel = document.createElement('details');
  panel.id = 'take-history-panel';
  panel.className = 'take-history-panel';

  const summary = document.createElement('summary');
  summary.textContent = t('takeHistory.summary');

  const sheet = document.createElement('div');
  sheet.className = 'take-history-sheet';

  const heading = document.createElement('div');
  heading.className = 'take-history-panel-heading';
  const headingCopy = document.createElement('div');
  headingCopy.className = 'take-history-heading-copy';
  const headingLabel = document.createElement('strong');
  const headingCount = document.createElement('span');
  headingCopy.append(headingLabel, headingCount);
  const close = document.createElement('button');
  close.id = 'close-take-history';
  close.className = 'text-action panel-done';
  close.type = 'button';
  close.textContent = t('takeHistory.done');
  heading.append(headingCopy, close);

  const groups = document.createElement('div');
  groups.className = 'take-history-groups';

  sheet.append(heading, reviewNode, groups);
  panel.append(summary, sheet);
  document.querySelector('.live-shell')?.append(panel);

  return {
    panel,
    summary,
    sheet,
    headingLabel,
    headingCount,
    close,
    groups,
  };
}

if (root && recentButton && review && recordingPlayer && recordingDownload
  && transport && playButton) {
  root.classList.remove('last-take');
  root.classList.add('recent-take');
  review.classList.remove('take-review');
  review.classList.add('take-history-review');

  const {
    panel,
    summary,
    headingLabel,
    headingCount,
    close,
    groups: groupsNode,
  } = createHistoryPanel(review);

  const selectedSummary = document.createElement('div');
  selectedSummary.className = 'take-history-selected';
  const selectedWhen = document.createElement('strong');
  const selectedMeta = document.createElement('span');
  selectedSummary.append(selectedWhen, selectedMeta);

  const reviewFooter = document.createElement('div');
  reviewFooter.className = 'take-history-review-footer';
  const reviewNoticeNode = document.createElement('span');
  reviewNoticeNode.className = 'take-history-notice';
  reviewNoticeNode.setAttribute('aria-live', 'polite');
  // One place to download from. A Take whose voice and music were both kept
  // offers them beside the whole recording; any other Take has one file.
  const downloads = document.createElement('div');
  downloads.className = 'take-history-downloads';
  const downloadsLabel = document.createElement('span');
  downloadsLabel.setAttribute('aria-hidden', 'true');
  const trackLink = (id) => {
    const link = document.createElement('a');
    link.id = id;
    link.className = 'take-download text-action';
    return link;
  };
  const voiceDownload = trackLink('download-voice');
  const musicDownload = trackLink('download-music');
  downloads.append(downloadsLabel, recordingDownload, voiceDownload, musicDownload);
  reviewFooter.append(reviewNoticeNode, downloads);

  function setDownload(link, href, name, text, label = null) {
    link.href = href;
    link.download = name;
    link.textContent = text;
    if (label) link.setAttribute('aria-label', label);
    else link.removeAttribute('aria-label');
  }

  function renderDownloads(entry, href) {
    const tracks = entry.tracks ?? null;
    const name = `relay-take-${shortTakeId(entry.takeId)}`;
    for (const node of [downloadsLabel, voiceDownload, musicDownload]) node.hidden = !tracks;
    if (!tracks) {
      setDownload(recordingDownload, href, `${name}.wav`, t('takeHistory.download'));
      return;
    }
    downloadsLabel.textContent = t('takeHistory.downloadTracks');
    setDownload(recordingDownload, href, `${name}.wav`, t('takeHistory.track.full'), t('takeHistory.track.fullAria'));
    setDownload(voiceDownload, artifactUrl(tracks.voice), `${name}-voice.wav`, t('takeHistory.track.voice'), t('takeHistory.track.voiceAria'));
    setDownload(musicDownload, artifactUrl(tracks.music), `${name}-music.wav`, t('takeHistory.track.music'), t('takeHistory.track.musicAria'));
  }

  review.replaceChildren(selectedSummary, recordingPlayer, transport, reviewFooter);
  const controls = mountMediaTransport(transport, {
    onToggle: toggleReview,
    onSeek: (seconds) => {
      recordingPlayer.currentTime = seconds;
      renderTransport();
    },
  });

  let historyEntries = [];
  // Each shown Take's distinct label, rebuilt with the list (locale, day).
  let recordedAtLabels = new Map();
  let builtListKey = null;
  const recordedAtLabel = (takeId) => recordedAtLabels.get(takeId) ?? t('takeHistory.unknownTime');
  let selectedTakeId = null;
  let currentArtifactHref = null;
  let lastReadyTakeId = null;
  let takeBusy = false;
  let localMicActive = false;
  let roomMicActive = false;
  let secondaryCapturePending = false;
  let secondaryJoined = false;
  // Who holds the second Mic in the room, from live-status: tabs of one
  // browser share this identity and usually one speaker.
  let roomSecondaryId = null;
  let reviewNoticeKind = null;
  // The selected recording's length from its Take, until the file says.
  let selectedDurationS = null;
  // Each recording's waveform, once read; a failed read leaves the line.
  const shapeByHref = new Map();
  let shapeRequest = null;

  function phoneOwnsMic() {
    return localMicActive || roomMicActive || secondaryCapturePending || secondaryJoined
      || (roomSecondaryId !== null && roomSecondaryId === window.relayParticipantId);
  }

  function noticeCopy() {
    if (reviewNoticeKind === 'release') return t('takeHistory.notice.release');
    if (reviewNoticeKind === 'paused') return t('takeHistory.notice.paused');
    if (reviewNoticeKind === 'unavailable') return t('takeHistory.notice.unavailable');
    return '';
  }

  function renderNotice() {
    reviewNoticeNode.textContent = noticeCopy();
  }

  function reviewDuration() {
    const fromFile = recordingPlayer.duration;
    return Number.isFinite(fromFile) && fromFile > 0 ? fromFile : selectedDurationS;
  }

  function renderTransport() {
    controls.render({
      playing: !recordingPlayer.paused,
      position: recordingPlayer.currentTime,
      duration: reviewDuration(),
    });
  }

  function loadShape(href, artifactHref) {
    shapeRequest?.abort();
    shapeRequest = null;
    if (shapeByHref.has(href)) {
      controls.setShape(shapeByHref.get(href));
      return;
    }
    controls.setShape(null);
    const request = new AbortController();
    shapeRequest = request;
    fetch(artifactHref, { signal: request.signal, cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => {
        const shape = Array.isArray(body?.rmsDb) ? body.rmsDb : null;
        if (shape) shapeByHref.set(href, shape);
        if (shapeRequest === request && currentArtifactHref === href) controls.setShape(shape);
      })
      .catch(() => {})
      .finally(() => {
        if (shapeRequest === request) shapeRequest = null;
      });
  }

  // Holding a Mic, the recording never starts: refused before play(), so not
  // a moment of it reaches the Mic. The 'play' guard below still covers a
  // start from anywhere else (a headset button, the lock screen).
  function toggleReview() {
    if (!recordingPlayer.paused) {
      recordingPlayer.pause();
      return;
    }
    if (phoneOwnsMic()) {
      reviewNoticeKind = 'release';
      renderNotice();
      return;
    }
    if (!recordingPlayer.getAttribute('src')) return;
    recordingPlayer.play().catch((error) => {
      // Paused again before it began (the guard, a new selection): not a failure.
      if (error?.name === 'AbortError') return;
      reviewNoticeKind = 'unavailable';
      renderNotice();
    });
  }

  function stopReviewForMic(kind) {
    if (!recordingPlayer.paused) recordingPlayer.pause();
    reviewNoticeKind = kind;
    renderNotice();
  }

  function reconcileMicFeedbackGuard() {
    if (phoneOwnsMic()) {
      if (!recordingPlayer.paused) stopReviewForMic('paused');
      return;
    }
    // Putting the Mic down ends only the Mic's notices; a recording that
    // can't be read still can't.
    if (reviewNoticeKind === 'release' || reviewNoticeKind === 'paused') {
      reviewNoticeKind = null;
      renderNotice();
    }
  }

  // Which edges of the list hide more of it, for the fade there.
  function renderListEdges() {
    const { scrollTop, scrollHeight, clientHeight } = groupsNode;
    groupsNode.dataset.moreAbove = String(scrollTop > 1);
    groupsNode.dataset.moreBelow = String(scrollTop + clientHeight < scrollHeight - 1);
  }
  groupsNode.addEventListener('scroll', renderListEdges, { passive: true });
  new ResizeObserver(renderListEdges).observe(groupsNode);

  // Only a screen too short to hold the review in place (take-history.css)
  // can scroll it away; elsewhere it is always in view.
  function revealReviewAfterSelection() {
    const sheet = panel.querySelector('.take-history-sheet');
    if (!sheet) return;
    const sheetRect = sheet.getBoundingClientRect();
    const reviewRect = review.getBoundingClientRect();
    const headingRect = panel.querySelector('.take-history-panel-heading')?.getBoundingClientRect();
    const visibleTop = Math.max(sheetRect.top, headingRect?.bottom ?? sheetRect.top);
    if (reviewRect.top >= visibleTop && reviewRect.bottom <= sheetRect.bottom) return;
    sheet.scrollTop += reviewRect.top - visibleTop;
  }

  function groupLabel(group) {
    if (group.kind === 'song') return group.songTitle ?? t('takeHistory.group.song');
    if (group.kind === 'voice') return t('takeHistory.group.voice');
    if (group.kind === 'localFile') {
      return group.localFileTitle
        ? t('takeHistory.group.localFile', { title: group.localFileTitle })
        : t('takeHistory.group.localFileUntitled');
    }
    return t('takeHistory.group.recovered');
  }

  function createGroup(group) {
    const section = document.createElement('section');
    section.className = 'take-history-group';

    const groupHeading = document.createElement('div');
    groupHeading.className = 'take-history-group-heading';

    if (group.kind === 'song' && group.videoId) {
      const artwork = document.createElement('img');
      artwork.className = 'take-history-artwork';
      artwork.src = `https://i.ytimg.com/vi/${encodeURIComponent(group.videoId)}/mqdefault.jpg`;
      artwork.alt = '';
      artwork.loading = 'lazy';
      groupHeading.append(artwork);
    }

    const copy = document.createElement('div');
    copy.className = 'take-history-group-copy';
    const label = document.createElement('strong');
    label.textContent = groupLabel(group);
    const count = document.createElement('span');
    count.textContent = takeCount(group.entries.length);
    copy.append(label, count);
    groupHeading.append(copy);

    const list = document.createElement('div');
    list.className = 'take-history-list';
    for (const entry of group.entries) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'take-history-item';
      button.dataset.takeId = entry.takeId;
      button.setAttribute('aria-pressed', String(entry.takeId === selectedTakeId));

      const when = document.createElement('strong');
      when.textContent = recordedAtLabel(entry.takeId);
      const meta = document.createElement('span');
      meta.textContent = takeMeta(entry);
      button.append(when, meta);
      button.addEventListener('click', (event) => {
        const keyboardActivation = event.detail === 0;
        selectedTakeId = entry.takeId;
        reviewNoticeKind = null;
        renderSelection();
        revealReviewAfterSelection();
        if (keyboardActivation) playButton.focus({ preventScroll: true });
      });
      list.append(button);
    }

    section.append(groupHeading, list);
    return section;
  }

  function renderSelection() {
    for (const button of groupsNode.querySelectorAll('[data-take-id]')) {
      const selected = button.dataset.takeId === selectedTakeId;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    }

    const selected = historyEntries.find((entry) => entry.takeId === selectedTakeId) ?? null;
    if (!selected) {
      review.hidden = true;
      recordingPlayer.pause();
      recordingPlayer.removeAttribute('src');
      recordingPlayer.load();
      recordingDownload.removeAttribute('href');
      recordingDownload.removeAttribute('download');
      currentArtifactHref = null;
      selectedDurationS = null;
      shapeRequest?.abort();
      controls.setShape(null);
      renderTransport();
      return;
    }

    review.hidden = false;
    selectedWhen.textContent = recordedAtLabel(selected.takeId);
    selectedMeta.textContent = takeMeta(selected);

    // The player loads only while history is open: a closed sheet fetching
    // the selected WAV on every room entry cost each visitor about 1 MiB.
    const href = artifactUrl(selected.artifact.url);
    const durationMs = Number(selected.artifact.durationMs);
    selectedDurationS = Number.isFinite(durationMs) && durationMs > 0 ? durationMs / 1000 : null;
    if (panel.open && currentArtifactHref !== href) {
      recordingPlayer.pause();
      recordingPlayer.src = href;
      recordingPlayer.load();
      currentArtifactHref = href;
      if (reviewNoticeKind === 'unavailable') reviewNoticeKind = null;
      loadShape(href, artifactUrl(selected.artifact.url.replace(/\.wav$/, '/shape')));
    }
    transport.setAttribute('aria-label', t('takeHistory.selectedPlaybackAria'));
    renderTransport();
    renderDownloads(selected, href);
    renderNotice();
  }

  function renderRecent() {
    if (takeBusy || historyEntries.length === 0) {
      root.hidden = true;
      return;
    }
    const latest = historyEntries[0];
    root.hidden = false;
    recentButton.textContent = t('takeHistory.last', {
      duration: formatDuration(latest.artifact.durationMs),
    });
  }

  function renderHistory() {
    headingLabel.textContent = t('takeHistory.summary');
    headingCount.textContent = takeCount(historyEntries.length);
    summary.textContent = t('takeHistory.summary');
    close.textContent = t('takeHistory.done');
    panel.setAttribute('aria-label', t('takeHistory.panelAria'));

    if (!historyEntries.some((entry) => entry.takeId === selectedTakeId)) {
      selectedTakeId = historyEntries[0]?.takeId ?? null;
    }
    // Status arrives on every Take change and every reconnect replays the
    // same snapshot: the list is rebuilt only when what it shows has changed
    // (the entries, the language, or the day that decides the date form).
    const listKey = `${intlLocale()}|${new Date().toDateString()}|${JSON.stringify(historyEntries)}`;
    if (listKey !== builtListKey) {
      builtListKey = listKey;
      // A Take button that had focus hands it to its replacement.
      const focused = document.activeElement;
      const focusedTakeId = focused instanceof HTMLElement && groupsNode.contains(focused)
        ? focused.dataset.takeId ?? null
        : null;
      recordedAtLabels = takeTimeLabels(historyEntries, formatRecordedAt);
      groupsNode.replaceChildren(...groupHistory(historyEntries).map(createGroup));
      if (focusedTakeId !== null) {
        const replacement = [...groupsNode.querySelectorAll('[data-take-id]')]
          .find((button) => button.dataset.takeId === focusedTakeId);
        replacement?.focus({ preventScroll: true });
      }
    }
    renderSelection();
    renderRecent();
    renderListEdges();
  }

  function closeHistory({ restoreFocus = true } = {}) {
    if (!recordingPlayer.paused) recordingPlayer.pause();
    panel.open = false;
    recentButton.setAttribute('aria-expanded', 'false');
    if (restoreFocus && !root.hidden) recentButton.focus({ preventScroll: true });
  }

  function requestOpenHistory() {
    const latest = historyEntries[0];
    if (!latest || takeBusy) return;
    selectedTakeId = latest.takeId;
    reviewNoticeKind = null;
    renderHistory();
    // This module owns recording/history state only. Live IA owns which
    // secondary surface is visible and will close System/header menus before
    // opening this dynamically-created panel.
    window.dispatchEvent(new Event('relay-open-take-history'));
  }

  recentButton.addEventListener('click', requestOpenHistory);
  close.addEventListener('click', () => closeHistory());
  panel.addEventListener('click', (event) => {
    if (event.target === panel) closeHistory();
  });
  panel.addEventListener('toggle', () => {
    recentButton.setAttribute('aria-expanded', String(panel.open));
    if (panel.open) renderSelection();
    if (!panel.open && !recordingPlayer.paused) recordingPlayer.pause();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && panel.open) closeHistory();
  });

  recordingPlayer.addEventListener('play', () => {
    if (phoneOwnsMic()) {
      stopReviewForMic('release');
      return;
    }
    reviewNoticeKind = null;
    renderNotice();
    dispatchReviewPlayback(true);
  });
  recordingPlayer.addEventListener('pause', () => dispatchReviewPlayback(false));
  recordingPlayer.addEventListener('ended', () => dispatchReviewPlayback(false));
  recordingPlayer.addEventListener('emptied', () => dispatchReviewPlayback(false));
  for (const type of ['play', 'pause', 'ended', 'emptied', 'timeupdate', 'durationchange', 'loadedmetadata', 'seeked']) {
    recordingPlayer.addEventListener(type, renderTransport);
  }
  // A selected recording whose file can't be read says so where the other
  // review notices speak. An emptied player (no selection) is not an error.
  recordingPlayer.addEventListener('error', () => {
    if (!recordingPlayer.getAttribute('src')) return;
    reviewNoticeKind = 'unavailable';
    renderNotice();
    renderTransport();
  });


  window.addEventListener('relay-take-status', (event) => {
    const status = event.detail;
    takeBusy = status?.lifecycle === 'recording' || status?.lifecycle === 'finalizing';
    if (takeBusy) {
      if (!recordingPlayer.paused) recordingPlayer.pause();
      if (panel.open) closeHistory({ restoreFocus: false });
    }
    historyEntries = historyFromStatus(status, historyEntries);
    // Only a Take this page has not seen finish becomes the selection. The
    // recorder replays its latest snapshot on every reconnect; that replay
    // must not move a singer off the older Take they are reviewing.
    if (status?.lifecycle === 'ready' && typeof status.take?.takeId === 'string'
      && status.take.takeId !== lastReadyTakeId) {
      lastReadyTakeId = status.take.takeId;
      selectedTakeId = status.take.takeId;
    }
    renderHistory();
  });

  window.addEventListener('relay-locale-changed', renderHistory);

  window.addEventListener('relay-choir-start-secondary-capture', () => {
    secondaryCapturePending = true;
    reconcileMicFeedbackGuard();
  });
  window.addEventListener('relay-choir-stop-secondary-capture', () => {
    secondaryCapturePending = false;
    reconcileMicFeedbackGuard();
  });
  window.addEventListener('relay-choir-guest-state', (event) => {
    secondaryJoined = event.detail?.enabled === true;
    if (typeof event.detail?.captureRequested === 'boolean') secondaryCapturePending = event.detail.captureRequested;
    reconcileMicFeedbackGuard();
  });
  window.dispatchEvent(new Event('relay-request-choir-guest-state'));

  window.addEventListener('relay-microphone-local-state', (event) => {
    localMicActive = event.detail?.active === true;
    reconcileMicFeedbackGuard();
  });

  window.addEventListener('relay-microphone-started', () => {
    if (recordingPlayer.paused) return;
    stopReviewForMic('paused');
  });

  window.addEventListener('relay-microphone-ended', reconcileMicFeedbackGuard);

  window.addEventListener('relay-room-second-mic', ({ detail }) => {
    roomSecondaryId = typeof detail?.secondaryId === 'string' ? detail.secondaryId : null;
    reconcileMicFeedbackGuard();
  });
  window.dispatchEvent(new Event('relay-request-room-second-mic'));

  window.addEventListener('relay-session-status', (event) => {
    const participantId = typeof window.relayParticipantId === 'string'
      ? window.relayParticipantId
      : null;
    const ownerId = typeof event.detail?.micOwnerId === 'string'
      ? event.detail.micOwnerId
      : null;
    const nextRoomMicActive = Boolean(participantId && ownerId === participantId);
    if (roomMicActive === nextRoomMicActive) return;
    roomMicActive = nextRoomMicActive;
    reconcileMicFeedbackGuard();
  });

  Promise.resolve(window.relayIdentityReady).then(() => {
    reconcileMicFeedbackGuard();
    window.dispatchEvent(new Event('relay-request-session-status'));
  });

  root.hidden = true;
  review.hidden = true;
  renderHistory();
}
