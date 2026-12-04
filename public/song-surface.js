import './live-i18n.js';
import './youtube-song-metadata.js';
import {
  canChangeRoomSong,
  canRecoverPlayback,
  playbackLeaderHealth,
} from './playback-recovery.js';
import { formatTime } from './time-format.js';

const t = (key, vars) => window.relayI18n?.t(key, vars) ?? key;
const stage = document.querySelector('.song-stage');
const form = document.querySelector('.youtube-form');
const input = document.querySelector('#youtube-url');
const playerShell = document.querySelector('.youtube-player-shell');
const localReadout = document.querySelector('.youtube-readout');
const localNote = document.querySelector('#youtube-note');
const deviceNote = document.querySelector('#song-device-note');
const changeButton = document.querySelector('#change-youtube');
const headingTitle = document.querySelector('#song-heading-title');
const observer = document.querySelector('#song-observer');
const observerArtwork = document.querySelector('#room-song-artwork');
const observerState = document.querySelector('#room-song-state');
const observerTimeline = document.querySelector('#room-song-timeline');
const observerAuthor = document.querySelector('#room-song-author');
const observerPlaybackState = document.querySelector('#room-song-playback');

const ROLES = new Set(['empty', 'holder', 'preparing', 'observer']);
const STATE_LABELS = new Map([
  [-1, 'song.state.preparing'],
  [0, 'song.state.ended'],
  [1, 'song.state.playing'],
  [2, 'song.state.paused'],
  [3, 'song.state.buffering'],
  [5, 'song.state.ready'],
]);

/** A room position never reads past the end of the Song it belongs to. */
function roomPosition(room) {
  const position = Number(room.serverTime);
  const duration = Number(room.duration);
  return Number.isFinite(duration) && duration > 0 ? Math.min(position, duration) : position;
}

/**
 * The playback view repaints about eight times a second: the server sweeps the
 * room every 250ms and broadcasts the timeline and room snapshots as a pair.
 *
 * Assigning textContent replaces the element's text node even when the string
 * is identical, and Chrome drops a click whose pressed node was removed before
 * mouseup. An ordinary desktop press is long enough to straddle a repaint, so
 * unconditional writes made Change Song swallow real clicks. Paint text only
 * when it actually changed; that is also less layout churn per sweep.
 */
// Playback views arrive several times a second with mostly the same state:
// each write below happens only when the value changes.
function setText(node, value) {
  if (node.textContent !== value) node.textContent = value;
}

function setHidden(node, value) {
  if (node.hidden !== value) node.hidden = value;
}

function setData(node, key, value) {
  if (node.dataset[key] !== value) node.dataset[key] = value;
}

function setAttr(node, name, value) {
  if (node.getAttribute(name) !== value) node.setAttribute(name, value);
}

function cleanMetadata(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim();
}

if (
  stage && form && input && playerShell && localReadout && localNote
  && deviceNote && changeButton && headingTitle && observer && observerArtwork
  && observerState && observerTimeline && observerAuthor && observerPlaybackState
) {
  let role = 'connecting';
  let editing = false;
  let editingVideoId = null;
  let lastVideoId = null;
  let lastRoom = {};
  // The Robot said it cannot play this video. Only product status carries it.
  let robotCannotPlay = false;
  let canEditCurrentSong = false;
  let choirGuestEnabled = false;
  let lastPlaybackView = null;

  function roomSnapshot(detail) {
    const timeline = detail?.timeline && typeof detail.timeline === 'object' ? detail.timeline : {};
    const room = detail?.room && typeof detail.room === 'object' ? detail.room : {};
    return { ...timeline, ...room };
  }

  function roleCopy(nextRole) {
    if (nextRole === 'holder') return t('song.role.holder');
    if (nextRole === 'preparing') return t('song.role.preparing');
    if (nextRole === 'observer') return t('song.role.observer');
    if (nextRole === 'empty') return t('song.role.empty');
    return t('people.connecting');
  }

  function renderDeviceNote(recoverable) {
    // A video the room cannot play is not a normal state, and everyone needs to
    // see it: the singer's own phone may play it fine.
    if (robotCannotPlay) {
      setHidden(deviceNote, false);
      setText(deviceNote, t('song.robotCannotPlay'));
      return;
    }
    // Playback location is implementation context, not a persistent task. Keep
    // the heading quiet in the normal holder/observer/empty states and surface
    // it only while the user needs to understand a transition or recovery.
    const visible = recoverable || role === 'preparing' || role === 'connecting';
    setHidden(deviceNote, !visible);
    if (!visible) {
      setText(deviceNote, '');
      return;
    }
    setText(deviceNote, recoverable
      ? t('song.playbackControllerUnavailable')
      : roleCopy(role));
  }

  function renderObserver(room, recoverable) {
    const videoId = typeof room.videoId === 'string' ? room.videoId : null;
    const state = Number(room.state);
    const titleCopy = cleanMetadata(room.videoTitle) || t('song.roomSong');
    const authorCopy = cleanMetadata(room.videoAuthor);
    const stateLabel = recoverable
      ? t('song.playbackInterrupted')
      : STATE_LABELS.has(state)
        ? t(STATE_LABELS.get(state))
        : t('song.roomSong');

    if (!videoId && observer.dataset.song === 'none') {
      setText(observerState, t('song.role.empty'));
      setHidden(observerAuthor, true);
      setHidden(observerTimeline, true);
      setHidden(observerPlaybackState, true);
      if (observerArtwork.hasAttribute('src')) observerArtwork.removeAttribute('src');
      return;
    }
    setHidden(observerTimeline, false);

    // Observers get the full compact snapshot. Playback holders project only
    // the title into the heading row above the real YouTube controls.
    setText(headingTitle, titleCopy);
    setText(observerState, titleCopy);
    setText(observerAuthor, authorCopy);
    setHidden(observerAuthor, !authorCopy);
    setText(observerTimeline, `${formatTime(roomPosition(room))} / ${formatTime(room.duration)}`);
    setText(observerPlaybackState, stateLabel);
    setHidden(observerPlaybackState, !recoverable && state === 1);

    if (videoId) {
      // mqdefault is the 16:9 frame; hqdefault is 4:3 with the video's black
      // bars baked in, which the square artwork cell kept above and below.
      const nextSrc = `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg`;
      if (observerArtwork.src !== nextSrc) observerArtwork.src = nextSrc;
      setAttr(observerArtwork, 'alt', '');
    } else {
      if (observerArtwork.hasAttribute('src')) observerArtwork.removeAttribute('src');
      setAttr(observerArtwork, 'alt', '');
    }
  }

  function render(event) {
    const detail = event?.detail ?? {};
    lastPlaybackView = detail;
    const nextRole = ROLES.has(detail.role) ? detail.role : 'empty';
    const room = roomSnapshot(detail);
    const videoId = typeof room.videoId === 'string' ? room.videoId : null;
    const recoverable = canRecoverPlayback({ role: nextRole, timeline: room });
    const canChange = canChangeRoomSong({
      role: nextRole,
      timeline: room,
      isMicOwner: detail.isMicOwner === true,
      isMicFree: detail.isMicFree === true,
    });
    const handoffInProgress = nextRole === 'preparing'
      || (typeof room.handoffState === 'string' && room.handoffState !== 'idle');
    lastRoom = room;

    if (nextRole === 'empty' && !videoId && canChange) {
      editing = true;
      editingVideoId = null;
    } else if (editing && editingVideoId !== videoId) {
      editing = false;
      editingVideoId = null;
    } else if (!canChange && !handoffInProgress) {
      editing = false;
      editingVideoId = null;
    }

    role = nextRole;
    lastVideoId = videoId;
    canEditCurrentSong = canChange;
    setData(stage, 'playbackRole', role);
    setData(stage, 'songEditing', editing ? 'true' : 'false');
    setData(document.body, 'playbackRole', role);
    setData(stage, 'playbackHealth', playbackLeaderHealth(room));
    setData(document.body, 'playbackHealth', stage.dataset.playbackHealth);
    renderDeviceNote(recoverable);

    const holderWithSong = role === 'holder' && Boolean(videoId);
    const choirLocalFollower = choirGuestEnabled && role === 'observer' && Boolean(videoId);
    setData(stage, 'choirFollower', choirLocalFollower ? 'active' : 'off');
    setHidden(headingTitle, !(holderWithSong || choirLocalFollower));
    setHidden(form, !canChange || (Boolean(videoId) && !editing));
    setHidden(changeButton, !canChange || !videoId);
    setText(changeButton, editing ? t('song.cancel') : t('song.change'));
    setAttr(changeButton, 'aria-expanded', editing ? 'true' : 'false');

    // Once the old playback transport disappears, resolvePlaybackRole returns
    // `empty` so a new controller may recover the room. A Song still exists,
    // though: keep showing its compact music surface instead of replacing it
    // with an empty iframe/form. Mic state decides who receives the edit action.
    // No song, and this page cannot load one (someone else holds the Mic):
    // the card stays and says so, instead of an empty player frame the size
    // of a video. A song arriving fills the same card.
    const waitingForSong = role === 'empty' && !videoId && !canChange;
    const observerMode = role === 'observer' || (role === 'empty' && Boolean(videoId)) || waitingForSong;
    const song = waitingForSong ? 'none' : 'room';
    setData(observer, 'song', song);
    const metadataMode = observerMode || holderWithSong;
    setHidden(observer, !observerMode || choirLocalFollower);
    setHidden(playerShell, observerMode && !choirLocalFollower);
    setHidden(localReadout, observerMode && !choirLocalFollower);
    setHidden(localNote, observerMode);

    if (metadataMode) renderObserver(room, recoverable);
  }

  changeButton.addEventListener('click', () => {
    if (!canEditCurrentSong) return;
    // Opening is derived from the painted state so an authoritative playback
    // refresh cannot leave the local boolean one click ahead of the form.
    editing = form.hidden || stage.dataset.songEditing !== 'true';
    editingVideoId = editing ? lastVideoId : null;
    stage.dataset.songEditing = editing ? 'true' : 'false';
    form.hidden = !editing;
    setText(changeButton, editing ? t('song.cancel') : t('song.change'));
    changeButton.setAttribute('aria-expanded', editing ? 'true' : 'false');
    if (editing) input.focus();
  });

  window.addEventListener('relay-choir-guest-state', (event) => {
    const next = event.detail?.enabled === true;
    if (next === choirGuestEnabled) return;
    choirGuestEnabled = next;
    if (lastPlaybackView) render({ detail: lastPlaybackView });
  });
  window.addEventListener('relay:playback-view', render);
  window.addEventListener('relay-product-status', (event) => {
    const issues = Array.isArray(event?.detail?.issues) ? event.detail.issues : [];
    const next = issues.some((issue) => issue?.cause === 'robot-video-unplayable');
    if (next === robotCannotPlay) return;
    robotCannotPlay = next;
    renderDeviceNote(canRecoverPlayback({ role, timeline: lastRoom }));
  });
  window.addEventListener('relay-locale-changed', () => {
    const recoverable = canRecoverPlayback({ role, timeline: lastRoom });
    renderDeviceNote(recoverable);
    setText(changeButton, editing ? t('song.cancel') : t('song.change'));
    if (
      role === 'observer'
      || (Boolean(lastVideoId) && (role === 'holder' || role === 'empty'))
      || observer.dataset.song === 'none'
    ) {
      renderObserver(lastRoom, recoverable);
    }
  });
  stage.dataset.playbackRole = role;
  stage.dataset.songEditing = 'false';
  document.body.dataset.playbackRole = role;
}
