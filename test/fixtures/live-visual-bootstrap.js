const params = new URLSearchParams(location.search);
const state = params.get('state') || 'listener';
// States that are a listener's room with one more thing on top.
const LISTENER_VARIANTS = new Set(['lyrics', 'sound-held', 'duet-invite', 'duet', 'replay', 'system-warning', 'system-progress', 'recordings', 'no-song']);
// A listener while someone sings with no song loaded: this page cannot load one.
const noSong = state === 'no-song';
// Design Lab only: a room that the Lab drives through a Mic's life (free,
// starting, live, interrupted, handed to someone else; live with its audio
// dropping out or delayed (or stopped by the network, or live with its audio
// called stopped), its connection reconnecting, the room's state
// late) and feeds real takes' telemetry. `replay` watches someone else sing; `replay-singer` is the singer's
// own phone, which gets its capture analysis at once and the room's copy of it
// one control round trip later (the Lab can cut that copy off).
const replaySinger = state === 'replay-singer';
const replay = state === 'replay' || replaySinger;
// A Taiwan phone's control round trip through Cloudflare (measured ~310 ms).
const ROOM_ROUND_TRIP_MS = 310;
// The moment after pressing Take Mic in an empty room: the server has given
// this page the Mic and waits for its first audio.
const micStarting = state === 'mic-starting';
// This phone still holds the Mic, but its capture stopped and its connection
// dropped: the room holds the place (reconnecting) and offers Retry Mic.
const micRetry = state === 'mic-retry';
// Lyrics open while the song plays with no one on the Mic, or while this
// phone sings.
const lyricsFree = state === 'lyrics-free';
const lyricsSinger = state === 'lyrics-singer';
const lyricsOpen = state === 'lyrics' || lyricsFree || lyricsSinger;
const roomState = LISTENER_VARIANTS.has(state) ? 'listener' : micStarting ? 'empty' : replaySinger || lyricsSinger || micRetry ? 'singer' : lyricsFree ? 'change-song' : state;
const duetState = state === 'duet-invite' || state === 'duet';
const selfId = 'visual-self';
const ownerId = roomState === 'singer' || state === 'recording' ? selfId : 'visual-owner';
const now = Date.now();
// Content stress, for the Design Lab: `long` stretches every name and the
// title, `crowd` fills the room. CI screenshots the default.
const content = params.get('content') || 'default';
const longContent = content === 'long';
const OWNER_NAME = longContent ? 'Mellow Rabbit 57 · 一個很長很長的暱稱' : 'Mellow Rabbit 57';
const SELF_SINGER_NAME = longContent ? 'Amber Owl 24 · 今晚第一首，請大家多多包涵' : 'Amber Owl 24';
const SELF_NAME = longContent ? 'Jade Fox 18 · Listening from far away' : 'Jade Fox 18';
const SECOND_NAME = longContent ? 'Quiet Heron 3 · 第二支 Mic 的長名字' : 'Quiet Heron 3';
const CROWD = content === 'crowd'
  ? Array.from({ length: 22 }, (_, i) => ({ id: `visual-guest-${i}`, nickname: `Guest ${i + 1}`, connected: i % 7 !== 6 }))
  : [];

window.relayParticipantId = selfId;
window.relayIdentityReady = Promise.resolve();

const songSnapshot = {
  videoId: 'PZGwZwGQTlk',
  videoTitle: longContent
    ? '林俊傑 JJ Lin－偉大的渺小 Little Big Us（華納 Official HD 官方完整版 MV）Live at Taipei Arena Extended'
    : '林俊傑 JJ Lin－偉大的渺小',
  videoAuthor: longContent ? 'JJ Lin 林俊傑 · Warner Music Taiwan Official Channel' : 'JJ Lin 林俊傑',
  state: 1,
  serverTime: 102,
  duration: 311,
  handoffState: 'idle',
  playbackLeaderParticipantId: ownerId,
  playbackTransportId: 'visual-playback',
  playbackGeneration: 1,
  leaderConnected: true,
  leaderFresh: true,
  ageMs: 0,
};

// The room's two Take-stopping issues the Lab shows, as product-issues.ts
// files them. Getting the backing ready is a step the room finishes on its
// own, yet it is critical: until the backing arrives no Take can start.
const ROBOT_BACKING_STALLED = {
  code: 'robot-audio-unavailable',
  scope: 'robot',
  severity: 'critical',
  cause: 'backing-stalled',
  affects: ['song', 'recording'],
  recovery: 'automatic',
};
const BACKING_PREPARING = {
  code: 'audio-unavailable',
  scope: 'audio',
  severity: 'critical',
  cause: 'backing-not-ready',
  affects: ['song', 'recording'],
  recovery: 'automatic',
};

function productStatusFor(nextState) {
  if (nextState === 'reconnecting') return null;
  const empty = nextState === 'empty';
  // A song is playing but nobody holds the Mic, so a listener may change it.
  const micFree = empty || nextState === 'change-song';
  const recording = nextState === 'recording';
  const selfOwner = nextState === 'singer' || recording;
  const issueState = nextState === 'system-issue';
  const recordingBlocked = nextState === 'recording-blocked';
  const issues = issueState
    ? [{
        code: 'mic-audio-stalled',
        scope: 'mic',
        severity: 'warning',
        cause: 'mic-audio-stalled',
        affects: ['voice', 'recording'],
        recovery: 'retry-mic',
      }]
    : recordingBlocked
      ? [{ ...ROBOT_BACKING_STALLED }]
      : [];
  // Listener pages with one System line and nothing else wrong: a problem
  // (yellow) and a step the room goes through on its own.
  if (state === 'system-warning') {
    issues.push({
      code: 'mic-narrowband', scope: 'mic', severity: 'warning', cause: 'mic-narrowband',
      affects: ['voice', 'recording'], recovery: 'none',
    });
  } else if (state === 'system-progress') {
    issues.push({ ...BACKING_PREPARING });
  }
  // As the server decides: any critical issue blocks the room and the Take.
  const startTakeBlockingIssue = issues.find((issue) => issue.severity === 'critical') ?? null;
  return {
    type: 'product-status',
    lifecycle: empty ? 'ready' : 'live',
    health: startTakeBlockingIssue ? 'blocked' : issues.length > 0 ? 'degraded' : 'healthy',
    room: {
      participantCount: 2 + CROWD.length,
      mic: micFree
        ? { state: 'free', ownerId: null, ownerNickname: null }
        : issueState
          ? { state: 'interrupted', ownerId: 'visual-owner', ownerNickname: OWNER_NAME }
          : { state: 'live', ownerId: selfOwner ? selfId : 'visual-owner', ownerNickname: selfOwner ? SELF_SINGER_NAME : OWNER_NAME },
      song: empty ? { state: 'empty', videoId: null } : { state: 'playing', ...songSnapshot },
      duet: state === 'duet' ? { secondaryId: 'visual-second', secondaryNickname: SECOND_NAME, state: 'singing' } : null,
    },
    timing: { state: empty ? 'idle' : 'aligned' },
    take: { lifecycle: recording ? 'recording' : 'idle' },
    issues,
    // The room's one line of attention, as the server picks it from issues:
    // without it the yellow / red System line never appears in the Lab.
    attention: issues[0]
      ? { code: issues[0].code, scope: issues[0].scope, severity: issues[0].severity }
      : null,
    actions: {
      canStartTake: !micFree && !recording && !startTakeBlockingIssue,
      startTakeBlockedReason: micFree ? 'mix-not-active' : startTakeBlockingIssue ? 'room-blocked' : null,
      startTakeBlockingIssue,
    },
  };
}

let productStatus = productStatusFor(roomState);
if (micStarting) productStatus.room.mic = { state: 'starting', ownerId: selfId, ownerNickname: SELF_SINGER_NAME };
if (micRetry) {
  productStatus.room.mic = { state: 'reconnecting', ownerId: selfId, ownerNickname: SELF_SINGER_NAME };
  productStatus.issues = [{
    code: 'mic-reconnecting', scope: 'mic', severity: 'warning', cause: 'mic-transport-disconnected',
    affects: ['voice', 'recording'], recovery: 'automatic',
  }];
  productStatus.attention = { code: 'mic-reconnecting', scope: 'mic', severity: 'warning' };
  productStatus.health = 'degraded';
}
// Replay `stale`: the connection comes back but the room's state does not
// (the page keeps its last snapshot and marks it stale).
let roomLate = false;

const fixtureSockets = [];

class FixtureWebSocket extends EventTarget {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  constructor(url) {
    super();
    this.url = url;
    this.readyState = FixtureWebSocket.CONNECTING;
    fixtureSockets.push(this);
    queueMicrotask(() => {
      this.readyState = FixtureWebSocket.OPEN;
      this.dispatchEvent(new Event('open'));
    });
  }

  send(raw) {
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    if (message.type !== 'product-status-request' || !productStatus || roomLate) return;
    queueMicrotask(() => {
      this.dispatchEvent(new MessageEvent('message', {
        data: JSON.stringify(productStatus),
      }));
    });
  }

  close() {
    if (this.readyState === FixtureWebSocket.CLOSED) return;
    this.readyState = FixtureWebSocket.CLOSED;
    this.dispatchEvent(new Event('close'));
  }
}

window.WebSocket = FixtureWebSocket;

function presenceStateFor(nextState) {
  if (nextState === 'reconnecting') {
    return {
      authorityFresh: false,
      session: {
        participants: [
          { id: 'visual-owner', nickname: OWNER_NAME, connected: true },
          { id: selfId, nickname: SELF_NAME, connected: true },
        ],
        micOwnerId: 'visual-owner',
        micConnected: true,
      },
    };
  }
  const micFree = nextState === 'empty' || nextState === 'change-song';
  const selfOwner = nextState === 'singer' || nextState === 'recording';
  return {
    authorityFresh: true,
    session: {
      participants: [
        { id: selfOwner ? selfId : 'visual-owner', nickname: selfOwner ? SELF_SINGER_NAME : OWNER_NAME, connected: true },
        { id: selfOwner ? 'visual-owner' : selfId, nickname: selfOwner ? OWNER_NAME : SELF_NAME, connected: true },
        ...(duetState ? [{ id: 'visual-second', nickname: SECOND_NAME, connected: true }] : []),
        ...CROWD,
      ],
      micOwnerId: micFree ? null : selfOwner ? selfId : 'visual-owner',
      micConnected: !micFree,
    },
  };
}

function micActionStateFor(nextState) {
  const reconnecting = nextState === 'reconnecting';
  const empty = nextState === 'empty' || nextState === 'change-song';
  const selfOwner = nextState === 'singer' || nextState === 'recording';
  const takeoverOpen = nextState === 'takeover';
  const owner = empty ? null : {
    id: selfOwner ? selfId : 'visual-owner',
    nickname: selfOwner ? SELF_SINGER_NAME : OWNER_NAME,
  };
  return {
    owner,
    takeoverOpen,
    takeoverPending: false,
    primaryMode: empty || selfOwner ? 'microphone' : 'takeover',
    authorityFresh: !reconnecting,
    commandChannelFresh: !reconnecting,
    mine: selfOwner,
    localPublisherActive: selfOwner,
    releaseVisible: selfOwner,
    primaryActionable: !reconnecting && !selfOwner,
    takeoverConfirmActionable: !reconnecting && takeoverOpen,
    takeoverCancelActionable: takeoverOpen,
    failure: null,
  };
}

function recordingStateFor(nextState) {
  if (nextState === 'recording') {
    return {
      lifecycle: 'recording',
      take: { takeId: 'visual-take', startedAtMs: now - 18_000 },
      authorityFresh: true,
      commandChannelFresh: true,
      canStart: false,
      canStop: true,
      startPending: false,
      startBlockedReason: 'take-active',
      startBlockingIssue: null,
      snapshotObservedAt: now,
      commandError: null,
    };
  }
  if (nextState === 'reconnecting') {
    return {
      lifecycle: 'idle',
      take: null,
      authorityFresh: false,
      commandChannelFresh: false,
      canStart: false,
      canStop: false,
      startPending: false,
      startBlockedReason: 'reconnecting',
      startBlockingIssue: null,
      snapshotObservedAt: now,
      commandError: null,
    };
  }
  // Changing the song leaves the current one playing: the Robot keeps the mix
  // running, so a Take can record the music with nobody on the Mic.
  const empty = nextState === 'empty';
  const blockingIssue = nextState === 'recording-blocked'
    ? ROBOT_BACKING_STALLED
    : state === 'system-progress' ? BACKING_PREPARING : null;
  const canStart = !empty && !blockingIssue;
  return {
    lifecycle: 'idle',
    take: null,
    authorityFresh: true,
    commandChannelFresh: true,
    canStart,
    canStop: false,
    startPending: false,
    startBlockedReason: empty ? 'mix-not-active' : blockingIssue ? 'room-blocked' : null,
    startBlockingIssue: blockingIssue ? { ...blockingIssue } : null,
    snapshotObservedAt: now,
    commandError: null,
  };
}

// Room sound on this phone is paused from the press of Take Mic until the Mic
// is put down (listen.js forceMicMute), so nothing it plays reaches the Mic.
function roomSoundStateFor(nextState) {
  if (nextState === 'singer' || nextState === 'recording' || nextState === 'mic-starting') {
    return {
      state: 'mic-muted',
      phase: nextState === 'mic-starting' ? 'mic-starting' : 'mic-owned',
      muted: true,
      forcedReason: 'mic',
      volumePercent: 100,
    };
  }
  if (nextState === 'reconnecting') {
    return {
      state: 'ready',
      phase: 'reconnecting',
      muted: false,
      forcedReason: null,
      volumePercent: 100,
    };
  }
  if (nextState === 'sound-off') {
    // The listener switched Room sound off on this phone.
    return {
      state: 'muted',
      phase: '',
      muted: true,
      forcedReason: null,
      userMuted: true,
      volumePercent: 100,
    };
  }
  if (nextState === 'sound-held') {
    // The browser holds sound back until this device's first press.
    return {
      state: 'ready',
      phase: 'first-interaction',
      muted: false,
      forcedReason: null,
      volumePercent: 100,
    };
  }
  return {
    state: nextState === 'empty' ? 'ready' : 'audible',
    phase: nextState === 'empty' ? '' : 'playing',
    muted: false,
    forcedReason: null,
    volumePercent: 100,
  };
}

window.relayPresenceState = presenceStateFor(roomState);
window.relayMicActionState = micActionStateFor(roomState);
if (micStarting) {
  window.relayPresenceState.session.micOwnerId = selfId;
  Object.assign(window.relayMicActionState, {
    owner: { id: selfId, nickname: SELF_SINGER_NAME }, mine: true, primaryActionable: false,
  });
}
if (micRetry) {
  window.relayPresenceState.session.micConnected = false;
  Object.assign(window.relayMicActionState, { localPublisherActive: false, primaryMode: 'retry', primaryActionable: true });
}
window.relayRecordingState = recordingStateFor(roomState);
window.relayListenState = roomSoundStateFor(roomState === 'singer' ? 'singer' : state);

// Lyrics come through the production lookup, and only in the lyrics states.
// Every other state leaves fetch and song-lyrics.js alone, so a browser test
// can answer the lookup itself and load the module when it is ready.
// The lines are placeholders, not a real song's words.
const realFetch = window.fetch.bind(window);
if (lyricsOpen) window.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href);
  if (url.pathname === '/api/song-lyrics') {
    const lyrics = {
      text: Array.from({ length: 36 }, (_, i) => (i % 6 === 5 ? '' : `（第 ${i + 1} 行歌詞：示意文字）`)).join('\n'),
      source: 'Fixture',
    };
    return Promise.resolve(new Response(JSON.stringify({ videoId: url.searchParams.get('videoId'), lyrics }), {
      headers: { 'content-type': 'application/json' },
    }));
  }
  return realFetch(input, init);
};

await import('/live-ia.js');
await import('/mic-actions.js');
await import('/room-sound-ui.js');
await import('/recording-ui.js');
await import('/song-surface.js');
if (lyricsOpen) await import('/song-lyrics.js');
await import('/live-status.js');
// A listener can take the second Mic whenever someone else's Mic is live
// (choir-ui.js canJoin), so the replay listener gets the offer too.
if (duetState || state === 'replay') {
  await import('/choir-ui.js');
  window.dispatchEvent(new CustomEvent('relay-choir-availability', { detail: { available: true } }));
  window.dispatchEvent(new CustomEvent('relay-presence-state', { detail: window.relayPresenceState }));
}
// On the holder's phone the live publisher (app.js) says its Mic is on, which
// opens the Mic gain rail, and mix-controls.js makes the slider usable. Neither
// runs here, so the fixture does both.
if (ownerId === selfId && !micRetry) {
  window.dispatchEvent(new CustomEvent('relay-microphone-local-state', { detail: { active: true } }));
  document.querySelector('#mic-gain')?.removeAttribute('disabled');
}

if (noSong && productStatus) productStatus.room.song = { state: 'empty', videoId: null };
const playbackRole = roomState === 'empty' || noSong
  ? 'empty'
  : roomState === 'singer' || roomState === 'recording'
    ? 'holder'
    : 'observer';
window.dispatchEvent(new CustomEvent('relay:playback-view', {
  detail: {
    role: playbackRole,
    timeline: roomState === 'empty' || noSong ? { videoId: null, handoffState: 'idle' } : songSnapshot,
    // The room's song as the server reports it; song-lyrics reads the song from here.
    ...(roomState === 'empty' || noSong ? {} : { room: songSnapshot }),
    isMicOwner: roomState === 'singer' || roomState === 'recording',
    isMicFree: roomState === 'empty' || roomState === 'change-song',
  },
}));

const samples = [
  { rmsDbfs: -38, spectrumBands: [0.15, .32, .72, .55, .18], f0Hz: 110, pitchConfidence: .92 },
  { rmsDbfs: -31, spectrumBands: [0.10, .38, .88, .62, .22], f0Hz: 123, pitchConfidence: .94 },
  { rmsDbfs: -24, spectrumBands: [0.14, .50, .94, .75, .28], f0Hz: 147, pitchConfidence: .96 },
  { rmsDbfs: -29, spectrumBands: [0.10, .44, .80, .72, .33], f0Hz: 165, pitchConfidence: .93 },
  { rmsDbfs: -18, spectrumBands: [0.18, .60, 1.00, .66, .24], f0Hz: 196, pitchConfidence: .97 },
  { rmsDbfs: -26, spectrumBands: [0.12, .48, .82, .58, .18], f0Hz: 220, pitchConfidence: .95 },
  { rmsDbfs: -16, spectrumBands: [0.20, .66, .96, .54, .15], f0Hz: 262, pitchConfidence: .97 },
  { rmsDbfs: -27, spectrumBands: [0.12, .54, .78, .46, .11], f0Hz: 330, pitchConfidence: .94 },
  { rmsDbfs: -20, spectrumBands: [0.16, .70, .90, .48, .12], f0Hz: 392, pitchConfidence: .96 },
  { rmsDbfs: -33, spectrumBands: [0.10, .42, .62, .36, .08], f0Hz: 440, pitchConfidence: .93 },
];

function publishPresenceEvidence() {
  if (!productStatus || productStatus.room?.mic?.state !== 'live') return;
  for (const sample of samples) {
    window.dispatchEvent(new CustomEvent('relay-room-mic-presence', {
      detail: {
        active: true,
        ownerId: productStatus.room.mic.ownerId,
        captureGeneration: 1,
        ...sample,
      },
    }));
  }
}
if (!replay) {
  setTimeout(publishPresenceEvidence, 20);
  setInterval(publishPresenceEvidence, 120);
}

if (replay) {
  let generation = 1;
  let roomCut = false;
  let songRoom = songSnapshot;
  let view = { role: replaySinger ? 'holder' : 'observer', isMicOwner: replaySinger, isMicFree: false };
  // Who holds the Mic in the live phase; `handoff` gives it to someone else.
  let liveOwner = replaySinger ? { id: selfId, name: SELF_SINGER_NAME } : { id: 'visual-owner', name: OWNER_NAME };
  const withOwner = (status, micState) => {
    status.room.mic = { state: micState, ownerId: liveOwner.id, ownerNickname: liveOwner.name };
    return status;
  };
  const mine = () => liveOwner.id === selfId;
  const roleState = () => (mine() ? 'singer' : 'listener');
  // Phases in which the Mic is up and its voice reaches the room.
  const VOICE = new Set(['live', 'dropping', 'delayed', 'live-stalled']);
  const MIC_PROBLEM = { code: 'mic-audio-stalled', scope: 'mic', severity: 'warning', affects: ['voice', 'recording'] };
  const withIssue = (micState, issue) => {
    const status = withOwner(productStatusFor(roleState()), micState);
    status.issues = [issue];
    status.attention = { code: issue.code, scope: issue.scope, severity: issue.severity };
    status.health = 'degraded';
    return { status, presence: presenceStateFor(roleState()), mic: micActionStateFor(roleState()), micFree: false };
  };
  // The listener switched Room sound off (only a phone not holding the Mic
  // can: holding it pauses Room sound anyway).
  let soundOff = false;
  let holding = replaySinger;
  const roomSound = () => roomSoundStateFor(holding
    ? (document.body.dataset.replayPhase === 'starting' ? 'mic-starting' : 'singer')
    : soundOff ? 'sound-off' : 'listener');
  const phases = {
    free: () => ({ status: productStatusFor('change-song'), presence: presenceStateFor('change-song'), mic: micActionStateFor('change-song'), micFree: true }),
    starting: () => {
      const status = withOwner(productStatusFor(roleState()), 'starting');
      const presence = presenceStateFor(roleState());
      presence.session.micConnected = false;
      return { status, presence, mic: micActionStateFor(roleState()), micFree: false };
    },
    live: () => ({ status: withOwner(productStatusFor(roleState()), 'live'), presence: presenceStateFor(roleState()), mic: micActionStateFor(roleState()), micFree: false }),
    interrupted: () => {
      const status = withOwner(productStatusFor('system-issue'), 'interrupted');
      return { status, presence: presenceStateFor(roleState()), mic: micActionStateFor(roleState()), micFree: false };
    },
    // Mic problems the room reports while the Mic stays live, as
    // product-issues.ts files them: much of the audio missing, or late.
    dropping: () => withIssue('live', { ...MIC_PROBLEM, cause: 'mic-audio-intermittent', recovery: 'retry-mic' }),
    delayed: () => withIssue('live', { ...MIC_PROBLEM, cause: 'mic-uplink-delayed', recovery: 'automatic' }),
    // The cause and the Mic's state are not one to one: audio held up in the
    // network long enough stops the Mic (interrupted, cause still the
    // network's), and this phone giving up on its media path leaves the Mic
    // live with its audio called stopped (mediaRecoveryDegraded).
    'interrupted-delayed': () => withIssue('interrupted', { ...MIC_PROBLEM, cause: 'mic-uplink-delayed', recovery: 'automatic' }),
    'live-stalled': () => withIssue('live', { ...MIC_PROBLEM, cause: 'mic-audio-stalled', recovery: 'retry-mic' }),
    // The Mic's own connection drops; the room holds it for its owner.
    'mic-reconnecting': () => {
      const next = withIssue('reconnecting', {
        code: 'mic-reconnecting', scope: 'mic', severity: 'warning', cause: 'mic-transport-disconnected',
        affects: ['voice', 'recording'], recovery: 'automatic',
      });
      next.presence.session.micConnected = false;
      return next;
    },
  };
  const localOff = () => window.dispatchEvent(new CustomEvent('relay-local-mic-level', {
    detail: { active: false, captureGeneration: generation, peakDbfs: null, rmsDbfs: null, spectrumBands: null, f0Hz: null, pitchConfidence: 0 },
  }));
  window.__labReplay = {
    phase(name) {
      const before = document.body.dataset.replayPhase;
      if (name === 'stale') {
        // The room's state stops arriving: the socket drops, the page
        // reconnects (live-status.js, 1 s) and asks again, and the room does
        // not answer until the next phase. This phone's own Mic, Room sound and
        // Mic gain stay as they were; only the room's word on them is late,
        // and so is the Take's (recorder.js reads the same status).
        roomLate = true;
        for (const socket of fixtureSockets) socket.close();
        window.dispatchEvent(new CustomEvent('relay-recording-state', { detail: recordingStateFor('reconnecting') }));
        window.dispatchEvent(new CustomEvent('relay-presence-state', {
          detail: { ...presenceStateFor(roleState()), authorityFresh: false },
        }));
        window.dispatchEvent(new CustomEvent('relay-mic-action-state', {
          detail: { ...micActionStateFor(roleState()), authorityFresh: false, commandChannelFresh: false, primaryActionable: false },
        }));
        document.body.dataset.replayPhase = name;
        return;
      }
      roomLate = false;
      if (name === 'live-stalled') {
        // take-start-policy.ts: a given-up media path blocks a Take.
        window.dispatchEvent(new CustomEvent('relay-recording-state', {
          detail: { ...recordingStateFor(roomState), canStart: false, startBlockedReason: 'mic-audio-stalled' },
        }));
      } else if (before === 'stale' || before === 'live-stalled') {
        window.dispatchEvent(new CustomEvent('relay-recording-state', { detail: recordingStateFor(roomState) }));
      }
      const handedOff = name === 'handoff';
      if (name === 'handoff') {
        // Someone else takes the Mic while it is live.
        liveOwner = liveOwner.id === 'visual-second'
          ? (replaySinger ? { id: selfId, name: SELF_SINGER_NAME } : { id: 'visual-owner', name: OWNER_NAME })
          : { id: 'visual-second', name: SECOND_NAME };
        name = 'live';
      } else if (name === 'starting' || name === 'free') {
        liveOwner = replaySinger ? { id: selfId, name: SELF_SINGER_NAME } : { id: 'visual-owner', name: OWNER_NAME };
      }
      const next = phases[name]?.();
      if (!next) return;
      const wasMine = productStatus?.room?.mic?.ownerId === selfId && productStatus.room.mic.state === 'live';
      // A new capture: the Mic comes up, or passes to someone else.
      if (VOICE.has(name) && (handedOff || !VOICE.has(before))) generation += 1;
      productStatus = next.status;
      if (wasMine && !(VOICE.has(name) && mine())) localOff();
      for (const socket of fixtureSockets) {
        socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(productStatus) }));
      }
      window.dispatchEvent(new CustomEvent('relay-presence-state', { detail: next.presence }));
      window.dispatchEvent(new CustomEvent('relay-mic-action-state', { detail: next.mic }));
      // This phone's own Mic, as listen.js, app.js and mix-controls.js report
      // it: Room sound paused while it holds the Mic; the slider usable once
      // the Mic is up; the rail closed when the Mic is put down or taken.
      holding = mine() && !next.micFree;
      document.body.dataset.replayPhase = name;
      window.dispatchEvent(new CustomEvent('relay-listen-state', { detail: roomSound() }));
      const micGain = document.querySelector('#mic-gain');
      if (!holding) {
        window.dispatchEvent(new CustomEvent('relay-microphone-local-state', { detail: { active: false } }));
        micGain?.setAttribute('disabled', '');
      } else if (name === 'starting' || name === 'mic-reconnecting') {
        // Mic gain is a command on this phone's own Mic connection
        // (app.js publisherCommandAuthority): unusable until it is up again.
        micGain?.setAttribute('disabled', '');
      } else if (VOICE.has(name)) {
        window.dispatchEvent(new CustomEvent('relay-microphone-local-state', { detail: { active: true } }));
        micGain?.removeAttribute('disabled');
      }
      view = { role: holding ? 'holder' : 'observer', isMicOwner: holding, isMicFree: next.micFree };
      window.dispatchEvent(new CustomEvent('relay:playback-view', {
        detail: { ...view, timeline: songSnapshot, room: songRoom },
      }));
    },
    // The room's song stops, or starts again from its beginning.
    song(playing) {
      songRoom = { ...songSnapshot, state: playing ? 1 : 2, serverTime: 0 };
      window.dispatchEvent(new CustomEvent('relay:playback-view', {
        detail: { ...view, timeline: songRoom, room: songRoom, roomReceivedAtMs: performance.now() },
      }));
    },
    roomCut(cut) {
      roomCut = cut === true;
    },
    soundOff(off) {
      if (soundOff === (off === true)) return;
      soundOff = off === true;
      window.dispatchEvent(new CustomEvent('relay-listen-state', { detail: roomSound() }));
    },
    sample(sample) {
      if (!VOICE.has(document.body.dataset.replayPhase)) return;
      const owner = liveOwner.id;
      const at = generation;
      if (owner === selfId) {
        window.dispatchEvent(new CustomEvent('relay-local-mic-level', {
          detail: { active: true, captureGeneration: at, peakDbfs: sample.rmsDbfs + 6, ...sample },
        }));
      }
      const room = () => {
        if (roomCut || !VOICE.has(document.body.dataset.replayPhase) || liveOwner.id !== owner || generation !== at) return;
        window.dispatchEvent(new CustomEvent('relay-room-mic-presence', {
          detail: { active: true, ownerId: owner, captureGeneration: at, ...sample },
        }));
      };
      if (owner === selfId) setTimeout(room, ROOM_ROUND_TRIP_MS);
      else room();
    },
  };
  document.body.dataset.replayPhase = 'live';
}

await new Promise((resolve) => setTimeout(resolve, 20));
if (state === 'people') document.querySelector('.people-menu').open = true;
if (state === 'more') document.querySelector('#room-more').open = true;
if (state === 'system' || state === 'system-issue') document.querySelector('#system-panel').open = true;
if (state === 'change-song') document.querySelector('#change-youtube').click();
if (lyricsOpen) {
  const toggle = document.querySelector('#show-song-lyrics');
  for (let i = 0; i < 50 && toggle.hidden; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  toggle.click();
  const panel = document.querySelector('#song-lyrics');
  panel.scrollTop = Math.round((panel.scrollHeight - panel.clientHeight) / 2);
  panel.dispatchEvent(new Event('scroll'));
}

// Design Lab: the recordings library, open, with a room's worth of Takes. Two
// songs (one recorded before Takes kept the title), a Take of the song alone
// recorded while no one held the Mic, and a voice-only Take. The sung ones
// offer their voice and music apart. The WAVs are not served here, so the
// player stays empty.
if (state === 'recordings') {
  await import('/take-history.js');
  const minute = 60_000;
  const take = (n, minutesAgo, durationMs, extra) => ({
    takeId: `visual-take-${n}`,
    endedAtMs: now - minutesAgo * minute,
    songVideoId: null,
    songTitle: null,
    localFileTitle: null,
    voiced: true,
    artifact: { url: `/design-lab/takes/visual-take-${n}.wav`, durationMs },
    qualityVerdict: null,
    recovered: false,
    ...extra,
  });
  const tracks = (n) => ({
    voice: `/design-lab/takes/visual-take-${n}/voice.wav`,
    music: `/design-lab/takes/visual-take-${n}/music.wav`,
  });
  const songA = { songVideoId: songSnapshot.videoId, songTitle: longContent
    ? '一首標題非常非常長的歌 · A Very Long Song Title (Official Live Version 2026)'
    : '晴天' };
  const history = [
    take(1, 3, 236_000, { ...songA, tracks: tracks(1) }),
    take(2, 9, 241_000, { ...songA, voiced: false }),
    take(3, 16, 95_000, { ...songA, songTitle: null, tracks: tracks(3) }),
    take(4, 40, 73_000, {}),
    take(5, 62, 207_000, { songVideoId: 'paecvB1-uPE', voiced: null }),
    // Enough for the list to scroll under the selected recording.
    ...Array.from({ length: 10 }, (_, i) => take(6 + i, 68 + i * 5, 181_000 + i * 7_000, {
      songVideoId: 'paecvB1-uPE',
      voiced: i % 3 !== 1,
      tracks: i % 3 !== 1 ? tracks(6 + i) : null,
    })),
  ];
  window.dispatchEvent(new CustomEvent('relay-take-status', { detail: { lifecycle: 'idle', take: null, history } }));
  document.querySelector('#last-take-toggle')?.click();
}

// Pressing Take Mic disables it until the Mic is live (app.js startPublisher).
if (micStarting) document.querySelector('#start-publisher').disabled = true;

document.body.dataset.fixtureState = state;
window.__relayVisualReady = true;