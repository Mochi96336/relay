import {
  localFileMix, localFileSurface, lostMicToAnother, roomSongHoldsLocalFile,
} from './local-file-mix.js';

// Copy lives in i18n.js: the menu item is static markup that i18n.js
// translates before this module loads.

const t = (key, vars) => window.relayI18n?.t(key, vars) ?? key;
const $ = selector => document.querySelector(selector);

const moreMenu = $('#room-more');
const openButton = $('#open-local-file');
const openNote = $('#open-local-file-note');
const fileInput = $('#local-file-input');
const songStage = $('.song-stage');
const panel = $('#local-file-panel');
const title = $('#local-file-title');
const source = $('#local-file-source');
const closeButton = $('#local-file-close');
const transport = $('.local-file-transport');
const playButton = $('#local-file-play');
const seek = $('#local-file-seek');
const time = $('#local-file-time');
const note = $('#local-file-note');
const mixDetails = $('#local-file-mix');
const mixSummary = $('#local-file-mix-summary');
const music = $('#local-file-music');
const musicValue = $('#local-file-music-value');
const offset = $('#local-file-offset');
const offsetValue = $('#local-file-offset-value');
const latency = $('#local-file-latency');
const micGain = $('#mic-gain');

let micActive = window.relayActiveRole === 'publisher';
let roomSongPlaying = false;
// Room facts from ProductStatus: whose phone (if anyone's) is the song.
let roomLocalFile = null;
let roomMicOwnerId = null;
let roomMicOwnerName = null;
// The last participant seen holding the Mic; a reconnect grace's null in
// between does not count as a handoff.
let lastMicOwnerId = null;
let roomHasDuet = false;
// An i18n key, translated at render so a language switch reaches it too.
let transientNote = null;
let seeking = false;

function clock(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function offsetLabel(ms) {
  if (ms > 0) return t('localFile.offsetEarlier', { ms });
  if (ms < 0) return t('localFile.offsetLater', { ms: -ms });
  return '0 ms';
}

function syncVocalGain() {
  if (micGain) localFileMix.setVocalGainDb(Number(micGain.value));
}

function renderMenu() {
  const blocked = openBlockedReason();
  openButton.disabled = blocked !== null;
  openNote.textContent = blocked ? t(blocked) : '';
}

function renderOwner(standby) {
  title.textContent = localFileMix.title ?? '';
  // Waiting here while the room uses another phone's (or tab's) file: say
  // which one is on now, so this file reads as the next one.
  source.textContent = standby && roomLocalFile
    ? t('localFile.standbyNow', { title: roomLocalFile.title ?? t('localFile.untitled') })
    : t('localFile.label');
  closeButton.hidden = false;
  transport.hidden = false;
  mixDetails.hidden = false;

  const playing = localFileMix.playing;
  const ready = micActive && localFileMix.attached;
  // One song at a time: while the room's song plays, this one cannot start.
  const heldByRoom = roomSongPlaying && !playing;
  playButton.textContent = t(playing ? 'localFile.pause' : 'localFile.play');
  playButton.disabled = !playing && (!ready || heldByRoom);

  const duration = localFileMix.duration;
  seek.max = String(duration ?? 0);
  seek.disabled = duration === null;
  if (!seeking) seek.value = String(localFileMix.currentTime);
  time.textContent = `${clock(localFileMix.currentTime)} / ${clock(duration)}`;
  // What happened (transient) never hides what the singer can do now.
  // Another tab of this identity holds the Mic: the Take Mic button is not
  // offered here, so point at that tab instead.
  const siblingHoldsMic = !micActive && roomMicOwnerId !== null && roomMicOwnerId === window.relayParticipantId;
  const needsMic = siblingHoldsMic ? t('localFile.micInOtherTab') : t('localFile.needsMic');
  const nextStep = !ready ? needsMic : heldByRoom ? t('localFile.blockedSong') : '';
  note.textContent = [transientNote && t(transientNote), nextStep].filter(Boolean).join(' ');

  music.value = String(Math.round(localFileMix.musicLevel * 100));
  musicValue.value = `${music.value}%`;
  // The slider and its label show what the mix applies now, which a short
  // round trip can hold above the stored request (see minOffsetMs).
  offset.min = String(localFileMix.minOffsetMs);
  offset.value = String(localFileMix.appliedOffsetMs);
  offsetValue.value = offsetLabel(localFileMix.appliedOffsetMs);
  mixSummary.value = `${musicValue.value} · ${offsetValue.value}`;
  latency.textContent = localFileMix.attached ? t('localFile.latency', { ms: localFileMix.roundTripMs }) : '';
}

function renderObserver() {
  title.textContent = roomLocalFile.title ?? t('localFile.untitled');
  source.textContent = t('localFile.from', { name: roomMicOwnerName ?? '' });
  closeButton.hidden = true;
  transport.hidden = true;
  mixDetails.hidden = true;
  note.textContent = '';
}

// With no file open the panel is otherwise hidden, so a refused or closed
// file is explained there on its own for a few seconds.
let duetNoticeKey = null;
let duetNoticeTimer = null;
function showDuetNotice(key) {
  duetNoticeKey = key;
  clearTimeout(duetNoticeTimer);
  duetNoticeTimer = setTimeout(() => { duetNoticeKey = null; render(); }, 8_000);
  render();
}

// A file that opens after all answers the earlier refusal: closing it later
// must not bring that refusal back for the rest of its eight seconds.
function clearDuetNotice() {
  duetNoticeKey = null;
  clearTimeout(duetNoticeTimer);
  duetNoticeTimer = null;
}

/** Why the menu cannot open a file now, or null. The picker's answer uses the same rule. */
function openBlockedReason() {
  if (roomHasDuet) return 'localFile.blockedDuet';
  // A file already open may be replaced while the room's song plays: it is
  // held like the one it replaces and starts only once that song stops.
  if (roomSongPlaying && !localFileMix.active) return 'localFile.blockedSong';
  return null;
}

function renderDuetNotice() {
  title.textContent = '';
  source.textContent = t('localFile.label');
  closeButton.hidden = true;
  transport.hidden = true;
  mixDetails.hidden = true;
  note.textContent = t(duetNoticeKey);
}

function render() {
  renderMenu();
  const surface = localFileSurface({
    fileOpen: localFileMix.active,
    myId: window.relayParticipantId,
    micOwnerId: roomMicOwnerId,
    roomLocalFile,
    capturing: micActive,
  });
  const noticeOnly = surface === 'none' && duetNoticeKey !== null;
  panel.hidden = surface === 'none' && !noticeOnly;
  // Standby keeps the room's own song visible: someone else is singing.
  songStage.dataset.localFile = surface === 'owner' || surface === 'observer' ? 'on' : 'off';
  document.body.dataset.localFile = localFileMix.active ? 'on' : 'off';
  if (surface === 'owner' || surface === 'standby') renderOwner(surface === 'standby');
  else if (surface === 'observer') renderObserver();
  else if (noticeOnly) renderDuetNotice();
}

openButton.addEventListener('click', () => {
  if (moreMenu) moreMenu.open = false;
  fileInput.click();
});

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  fileInput.value = '';
  if (!file) return;
  // The picker may have been open while a second singer joined (a local file
  // and a duet cannot share the room, and the singer already in stays) or
  // while the room's song started. It answers by the menu's own rule.
  const blocked = openBlockedReason();
  if (blocked) {
    showDuetNotice(blocked);
    return;
  }
  clearDuetNotice();
  transientNote = null;
  localFileMix.open(file);
});

closeButton.addEventListener('click', () => {
  transientNote = null;
  localFileMix.close();
});

playButton.addEventListener('click', () => {
  transientNote = null;
  if (localFileMix.playing) {
    localFileMix.pause();
    return;
  }
  if (roomSongPlaying) return;
  syncVocalGain();
  void localFileMix.play();
});

seek.addEventListener('input', () => {
  seeking = true;
  time.textContent = `${clock(Number(seek.value))} / ${clock(localFileMix.duration)}`;
});
seek.addEventListener('change', () => {
  seeking = false;
  localFileMix.seek(Number(seek.value));
});

music.addEventListener('input', () => localFileMix.setMusicLevel(Number(music.value) / 100));
offset.addEventListener('input', () => localFileMix.setOffsetMs(Number(offset.value)));
micGain?.addEventListener('input', syncVocalGain);
micGain?.addEventListener('change', syncVocalGain);
// The Relay's confirmed gain arrives after the capture attaches.
window.addEventListener('relay-mic-gain-shown', syncVocalGain);

localFileMix.addEventListener('change', (event) => {
  const kind = event.detail?.kind;
  if (kind === 'attached') syncVocalGain();
  if (kind === 'play-failed') transientNote = 'localFile.playFailed';
  if (kind === 'mode' || kind === 'file') {
    transientNote = null;
    // A file opened while this page does not hold the Mic belongs to no
    // earlier singing here: the next singer taking the Mic leaves it ready.
    if (localFileMix.active && (roomMicOwnerId !== window.relayParticipantId || !micActive)) lastMicOwnerId = null;
  }
  render();
});

window.addEventListener('relay-microphone-local-state', (event) => {
  micActive = Boolean(event.detail?.active);
  // Why the last Mic session's song stopped is not this one's business.
  if (!micActive) transientNote = null;
  render();
});

window.addEventListener('relay-product-status', (event) => {
  const room = event.detail?.room;
  roomLocalFile = room?.localFile ?? null;
  roomMicOwnerId = room?.mic?.ownerId ?? null;
  roomMicOwnerName = room?.mic?.ownerNickname ?? null;
  if (roomMicOwnerId !== null) {
    // Someone took the Mic from this phone: its local song went with it.
    if (localFileMix.active && lostMicToAnother({
      previousOwnerId: lastMicOwnerId, nextOwnerId: roomMicOwnerId, myId: window.relayParticipantId,
    })) localFileMix.close();
    // This identity's Mic in a sibling tab is not this page singing: a later
    // handoff from that tab leaves the file waiting here open.
    lastMicOwnerId = roomMicOwnerId === window.relayParticipantId && !micActive ? null : roomMicOwnerId;
  }
  roomHasDuet = Boolean(room?.duet);
  // A join the room admitted just before this phone's file took effect: keep
  // the singer who joined, close the file here and say why.
  if (roomHasDuet && localFileMix.active) {
    localFileMix.close();
    showDuetNotice('localFile.closedForDuet');
  }
  render();
});

// One song at a time: the room's YouTube song would reach Listen through the
// Robot on top of the one mixed here.
window.addEventListener('relay:playback-view', (event) => {
  const next = roomSongHoldsLocalFile(event.detail?.room);
  if (next && !roomSongPlaying && localFileMix.playing) transientNote = 'localFile.roomSongPaused';
  // Every view while the room song plays, not only its first: this also
  // withdraws a local play still waiting to start.
  if (next && localFileMix.active) localFileMix.pause();
  roomSongPlaying = next;
  render();
});

window.addEventListener('relay-locale-changed', render);
render();
