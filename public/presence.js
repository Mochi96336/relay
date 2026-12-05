import { authorityState } from './authority-freshness.js';
import { choirCommandMessage, ChoirSeatCommands } from './choir-commands.js';
import { sendParticipantAuthentication } from './participant-auth.js';
import { openRelaySocket } from './relay-socket.js';
import { waitForSocketOpen } from './socket-open.js';
window.relayIdentityReady = (async () => {
  const identityButton = document.querySelector('#identity-name');
  const identityInput = document.querySelector('#identity-input');
  const releaseButton = document.querySelector('#release-mic');
  const confirmTakeoverButton = document.querySelector('#confirm-takeover');
  const cancelTakeoverButton = document.querySelector('#cancel-takeover');
  const publisherButton = document.querySelector('#start-publisher');

  if (
    !identityButton || !identityInput || !releaseButton || !confirmTakeoverButton
    || !cancelTakeoverButton || !publisherButton
  ) return;

  const PARTICIPANT_ID_KEY = 'relay.participantId.v1';
  const PARTICIPANT_CAPABILITY_KEY = 'relay.participantCapability.v1';
  const NICKNAME_KEY = 'relay.nickname.v1';
  const PENDING_NICKNAME_KEY = 'relay.pendingNickname.v1';
  const RECONNECT_MS = 1_000;
  // The broadcasts handleMessage reads; Relay sends this socket no others.
  const PRESENCE_BROADCAST_TYPES = ['session-status', 'choir-available', 'choir-probe-response'];
  const adjectives = [
    'Blue', 'Quiet', 'Tiny', 'Silver', 'Mint', 'Soft', 'Bright', 'Lazy',
    'Lucky', 'Warm', 'Swift', 'Night', 'Sunny', 'Mellow', 'Cloud', 'Little',
  ];
  const nouns = [
    'Fox', 'Otter', 'Panda', 'Cat', 'Moth', 'Robin', 'Seal', 'Gecko',
    'Whale', 'Finch', 'Koala', 'Lynx', 'Sparrow', 'Rabbit', 'Dolphin', 'Bear',
  ];

  const NICKNAME_MAX_CHARACTERS = 32;

  function normalizeNickname(value) {
    if (typeof value !== 'string') return null;
    const normalized = Array.from(value.replace(/\s+/g, ' ').trim()).slice(0, NICKNAME_MAX_CHARACTERS).join('');
    return normalized || null;
  }

  function randomNickname() {
    const random = new Uint32Array(3);
    crypto.getRandomValues(random);
    return `${adjectives[random[0] % adjectives.length]} ${nouns[random[1] % nouns.length]} ${10 + (random[2] % 90)}`;
  }

  function randomParticipantCapability() {
    const random = new Uint8Array(32);
    crypto.getRandomValues(random);
    return Array.from(random, (value) => value.toString(16).padStart(2, '0')).join('');
  }

  async function participantIdForCapability(capability) {
    const bytes = new TextEncoder().encode(capability);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const publicId = Array.from(
      digest.subarray(0, 16),
      (value) => value.toString(16).padStart(2, '0'),
    ).join('');
    return `participant-${publicId}`;
  }

  async function storedIdentity() {
    let participantCapability = localStorage.getItem(PARTICIPANT_CAPABILITY_KEY);
    if (!participantCapability || !/^[0-9a-f]{64}$/.test(participantCapability)) {
      participantCapability = randomParticipantCapability();
      localStorage.setItem(PARTICIPANT_CAPABILITY_KEY, participantCapability);
    }

    const participantId = await participantIdForCapability(participantCapability);
    if (localStorage.getItem(PARTICIPANT_ID_KEY) !== participantId) {
      localStorage.setItem(PARTICIPANT_ID_KEY, participantId);
    }

    let nickname = normalizeNickname(localStorage.getItem(NICKNAME_KEY));
    if (!nickname) {
      nickname = randomNickname();
      localStorage.setItem(NICKNAME_KEY, nickname);
    }
    return { participantId, participantCapability, nickname };
  }

  let { participantId, participantCapability, nickname } = await storedIdentity();
  let pendingNickname = normalizeNickname(localStorage.getItem(PENDING_NICKNAME_KEY));
  if (pendingNickname) {
    nickname = pendingNickname;
    localStorage.setItem(NICKNAME_KEY, nickname);
  }

  let socket = null;
  let seatCommands = new ChoirSeatCommands();
  let reconnectTimer = null;
  let latestSession = null;
  let sessionAuthorityFresh = false;
  let choirAvailable = false;
  let choirAnnouncedOnConnection = false;
  let takeoverOwnerId = null;
  let startAfterTakeover = false;
  let takeoverFailure = null;
  let localPublisherActive = window.relayActiveRole === 'publisher';
  // A page that held the Mic and was reloaded cannot reopen it: a browser
  // opens the Mic only on a press. So it lets go at once, instead of showing a
  // hold that ends on its own. The mark lives in this tab's sessionStorage, so
  // another tab of the same person never lets go of a Mic that is reconnecting.
  const HELD_ON_UNLOAD_KEY = 'relay-mic-held-on-unload';
  let releaseAfterReload = sessionStorage.getItem(HELD_ON_UNLOAD_KEY) === participantId;
  sessionStorage.removeItem(HELD_ON_UNLOAD_KEY);
  window.addEventListener('pagehide', () => {
    if (localPublisherActive) sessionStorage.setItem(HELD_ON_UNLOAD_KEY, participantId);
    else sessionStorage.removeItem(HELD_ON_UNLOAD_KEY);
  });

  window.relayParticipantId = participantId;
  window.relayParticipantCapability = participantCapability;
  window.relayNickname = nickname;
  identityButton.textContent = nickname;

  function participantById(id) {
    return latestSession?.participants?.find((participant) => participant.id === id) ?? null;
  }

  function owner() {
    return participantById(latestSession?.micOwnerId ?? null);
  }

  function micActionState() {
    const currentOwner = owner();
    const mine = latestSession?.micOwnerId === participantId;
    const selfRetry =
      mine
      && !releaseAfterReload
      && !localPublisherActive
      && latestSession?.micConnected === false;
    const commandChannelFresh = socket?.readyState === WebSocket.OPEN;
    const takeoverOpen = Boolean(
      takeoverOwnerId
      && currentOwner
      && currentOwner.id === takeoverOwnerId
      && !mine,
    );
    const baseAuthority = authorityState({
      authorityFresh: sessionAuthorityFresh,
      lastKnownSnapshot: latestSession,
      commandChannelFresh,
      authorized: true,
      serverAllowed: true,
    });
    const primaryAuthority = authorityState({
      authorityFresh: sessionAuthorityFresh,
      lastKnownSnapshot: latestSession,
      commandChannelFresh,
      authorized: selfRetry || !mine,
      serverAllowed: !localPublisherActive,
    });
    const takeoverAuthority = authorityState({
      authorityFresh: sessionAuthorityFresh,
      lastKnownSnapshot: latestSession,
      commandChannelFresh,
      authorized: Boolean(currentOwner && currentOwner.id !== participantId),
      serverAllowed: takeoverOpen && !startAfterTakeover,
    });

    return {
      participantId,
      authorityFresh: baseAuthority.authorityFresh,
      lastKnownSnapshot: baseAuthority.lastKnownSnapshot,
      commandChannelFresh: baseAuthority.commandChannelFresh,
      owner: currentOwner ? {
        id: currentOwner.id,
        nickname: currentOwner.nickname,
        connected: currentOwner.connected,
      } : null,
      mine,
      localPublisherActive,
      releaseVisible: Boolean(mine || localPublisherActive),
      primaryMode: selfRetry ? 'retry' : currentOwner && !mine ? 'takeover' : 'take',
      primaryActionable: primaryAuthority.actionable,
      takeoverOpen,
      takeoverPending: takeoverOpen && startAfterTakeover,
      takeoverConfirmActionable: takeoverAuthority.actionable,
      takeoverCancelActionable: takeoverOpen && !startAfterTakeover,
      failure: takeoverOpen ? takeoverFailure : null,
    };
  }

  function publishMicActionState() {
    const detail = micActionState();
    window.relayMicActionState = detail;
    window.dispatchEvent(new CustomEvent('relay-mic-action-state', { detail }));
  }

  function publishPresenceState() {
    const detail = {
      session: latestSession,
      authorityFresh: sessionAuthorityFresh,
    };
    window.relayPresenceState = detail;
    window.dispatchEvent(new CustomEvent('relay-presence-state', { detail }));
  }

  window.addEventListener('relay-request-mic-action-state', publishMicActionState);
  window.addEventListener('relay-request-presence-state', publishPresenceState);
  // The second-Mic modules can finish loading after the server already said
  // whether Choir is on; a missed announcement left B's media client off, so
  // B joined but never sent audio. They ask for it again on load.
  window.addEventListener('relay-request-choir-availability', announceChoirAvailability);

  function cancelSpeculativePlaybackPrewarm() {
    window.dispatchEvent(new CustomEvent('relay:playback-prewarm-cancel'));
  }

  function hideTakeover({ cancelPrewarm = false } = {}) {
    if (cancelPrewarm) cancelSpeculativePlaybackPrewarm();
    takeoverOwnerId = null;
    startAfterTakeover = false;
    takeoverFailure = null;
    publishMicActionState();
  }

  function showTakeover(currentOwner) {
    takeoverOwnerId = currentOwner.id;
    startAfterTakeover = false;
    takeoverFailure = null;
    publishMicActionState();
  }

  function send(payload) {
    if (socket?.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(payload));
    return true;
  }

  /** Whether this server offers the second Mic, for its controls and media client. */
  function announceChoirAvailability() {
    // Feature support is separate from a transient control reconnect.
    // Freshness still gates every command; it must not stop B capture.
    window.dispatchEvent(new CustomEvent('relay-choir-availability', {
      detail: { available: choirAvailable },
    }));
  }

  // Second Mic commands travel on the established authenticated Presence
  // socket, carrying only what choir-commands.js lets each carry.
  window.addEventListener('relay-choir-command', (event) => {
    const message = choirCommandMessage(event.detail);
    if (!message) return;
    if (choirAvailable && sessionAuthorityFresh && send(seatCommands.outgoing(message))) return;
    if (message.type === 'choir-probe-request') window.dispatchEvent(new CustomEvent('relay-choir-probe-response', {
      detail: { commandId: message.commandId, reason: 'reconnecting' },
    }));
  });

  // This person's other tabs share the stored names. A tab back from offline
  // may hold a pending name that another tab has since replaced (still
  // pending there) or that the room has since confirmed past (no pending
  // left): what is stored now is the latest word, not this tab's memory.
  function adoptSharedRename() {
    const shared = normalizeNickname(localStorage.getItem(PENDING_NICKNAME_KEY));
    if (shared === pendingNickname) return;
    pendingNickname = shared;
    const stored = normalizeNickname(localStorage.getItem(NICKNAME_KEY));
    if (!stored) return;
    nickname = stored;
    window.relayNickname = nickname;
    if (document.activeElement !== identityInput) identityButton.textContent = nickname;
  }

  function sendPendingRename() {
    adoptSharedRename();
    if (!pendingNickname) return false;
    return send({ type: 'participant-rename', nickname: pendingNickname });
  }

  function reconcileSessionState() {
    if (!latestSession) {
      publishMicActionState();
      publishPresenceState();
      return;
    }

    const self = participantById(participantId);
    if (self && pendingNickname) {
      if (self.nickname === pendingNickname) {
        nickname = self.nickname;
        pendingNickname = null;
        localStorage.setItem(NICKNAME_KEY, nickname);
        localStorage.removeItem(PENDING_NICKNAME_KEY);
        window.relayNickname = nickname;
      } else {
        nickname = pendingNickname;
        window.relayNickname = nickname;
      }
    } else if (self && self.nickname !== nickname) {
      nickname = self.nickname;
      localStorage.setItem(NICKNAME_KEY, nickname);
      window.relayNickname = nickname;
    }
    if (document.activeElement !== identityInput) identityButton.textContent = nickname;

    const mine = latestSession.micOwnerId === participantId;
    if (releaseAfterReload && (!mine || localPublisherActive)) {
      releaseAfterReload = false;
    } else if (releaseAfterReload && latestSession.micConnected === false && send({ type: 'release-mic' })) {
      releaseAfterReload = false;
      return;
    }
    if (startAfterTakeover && mine && latestSession.micConnected === true) {
      hideTakeover();
    } else if (!startAfterTakeover && takeoverOwnerId && latestSession.micOwnerId !== takeoverOwnerId) {
      hideTakeover({ cancelPrewarm: true });
    }

    publishMicActionState();
    publishPresenceState();
  }

  function publishSessionStatus() {
    if (!latestSession) return;
    window.dispatchEvent(new CustomEvent('relay-session-status', { detail: latestSession }));
  }

  window.addEventListener('relay-request-session-status', publishSessionStatus);

  function handleMessage(message) {
    if (message.type === 'choir-probe-response') {
      window.dispatchEvent(new CustomEvent('relay-choir-probe-response', { detail: message }));
      return;
    }
    if (message.type === 'choir-available') {
      choirAnnouncedOnConnection = true;
      choirAvailable = true;
      announceChoirAvailability();
      return;
    }
    if (['choir-secondary-consent-status', 'choir-consent-rejected'].includes(message.type)) {
      if (choirAvailable && seatCommands.accepts(message)) window.dispatchEvent(
        new CustomEvent('relay-choir-message', { detail: message }),
      );
      return;
    }
    if ([
      'choir-media-ready', 'choir-media-rejected',
      'choir-secondary-media-claim', 'choir-probe', 'choir-probe-retired', 'choir-secondary-lead',
    ].includes(message.type)) {
      if (choirAvailable) window.dispatchEvent(new CustomEvent(
        'relay-choir-media-message', { detail: message },
      ));
      return;
    }
    if (message.type !== 'session-status') return;
    const previousIncarnation = latestSession?.serverIncarnation;
    const nextIncarnation = message.serverIncarnation;
    const sameIncarnation = typeof previousIncarnation === 'string'
      && typeof nextIncarnation === 'string'
      && previousIncarnation === nextIncarnation;
    if (sameIncarnation && Number(message.revision) < Number(latestSession.revision)) return;
    if (
      typeof previousIncarnation === 'string'
      && typeof nextIncarnation === 'string'
      && previousIncarnation !== nextIncarnation
    ) {
      if (!choirAnnouncedOnConnection) {
        choirAvailable = false;
        announceChoirAvailability();
      }
      hideTakeover({ cancelPrewarm: true });
    }
    latestSession = message;
    sessionAuthorityFresh = true;
    reconcileSessionState();
    publishSessionStatus();
    announceChoirAvailability();
  }

  function scheduleReconnect() {
    if (reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect().catch(scheduleReconnect);
    }, RECONNECT_MS);
  }

  async function connect() {
    if (socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) return;
    sessionAuthorityFresh = false;
    choirAnnouncedOnConnection = false;
    announceChoirAvailability();
    publishMicActionState();
    publishPresenceState();

    const next = openRelaySocket();
    socket = next;
    seatCommands = new ChoirSeatCommands();
    try {
      await waitForSocketOpen(next);
    } catch (error) {
      // A failed or timed-out handshake leaves no socket that blocks the retry.
      if (socket === next) socket = null;
      throw error;
    }

    if (socket !== next) {
      next.close();
      return;
    }

    sessionAuthorityFresh = false;
    publishMicActionState();
    publishPresenceState();

    next.addEventListener('message', (event) => {
      if (socket !== next || typeof event.data !== 'string') return;
      // Only a malformed message is dropped; a fault in handling one surfaces.
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      handleMessage(message);
    });
    next.addEventListener('close', () => {
      if (socket !== next) return;
      socket = null;
      sessionAuthorityFresh = false;
      announceChoirAvailability();
      publishMicActionState();
      publishPresenceState();
      scheduleReconnect();
    });
    next.addEventListener('error', () => {
      try { next.close(); } catch {}
    });

    next.send(JSON.stringify({ type: 'broadcast-subscribe', types: PRESENCE_BROADCAST_TYPES }));
    sendParticipantAuthentication(next);
    next.send(JSON.stringify({ type: 'session-status-request' }));
    sendPendingRename();
  }

  publisherButton.addEventListener('click', (event) => {
    const state = micActionState();
    if (!state.primaryActionable) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (state.primaryMode === 'retry') {
      // Keep this inside the original click gesture for iOS AudioSession
      // authority, but stop the ordinary Mic-intent listeners: a local capture
      // retry must not move Song playback between tabs.
      event.preventDefault();
      event.stopImmediatePropagation();
      window.dispatchEvent(new CustomEvent('relay-retry-microphone'));
      return;
    }
    const currentOwner = owner();
    if (!currentOwner || currentOwner.id === participantId) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    showTakeover(currentOwner);
  }, true);

  confirmTakeoverButton.addEventListener('click', () => {
    if (!micActionState().takeoverConfirmActionable) return;
    const currentOwner = owner();
    if (!currentOwner || currentOwner.id === participantId) {
      hideTakeover({ cancelPrewarm: true });
      if (!publisherButton.disabled) publisherButton.click();
      return;
    }

    takeoverOwnerId = currentOwner.id;
    startAfterTakeover = true;
    takeoverFailure = null;
    publishMicActionState();
    window.dispatchEvent(new CustomEvent('relay-request-microphone', {
      detail: { takeoverExpectedOwnerId: currentOwner.id },
    }));
  });

  cancelTakeoverButton.addEventListener('click', () => {
    if (!micActionState().takeoverCancelActionable) return;
    hideTakeover({ cancelPrewarm: true });
  });

  releaseButton.addEventListener('click', () => {
    send({ type: 'release-mic' });
    window.dispatchEvent(new CustomEvent('relay-release-microphone'));
  });

  function beginRename() {
    identityInput.value = nickname;
    identityButton.hidden = true;
    identityInput.hidden = false;
    identityInput.focus();
    identityInput.select();
  }

  // Hiding the focused field blurs it, and blur commits: the field is reset
  // before it hides, and a blur on a hidden field commits nothing.
  function cancelRename() {
    identityInput.value = nickname;
    identityInput.hidden = true;
    identityButton.hidden = false;
  }

  function commitRename() {
    const next = normalizeNickname(identityInput.value);
    if (!next) {
      cancelRename();
      return;
    }
    nickname = next;
    pendingNickname = next;
    localStorage.setItem(NICKNAME_KEY, nickname);
    localStorage.setItem(PENDING_NICKNAME_KEY, pendingNickname);
    window.relayNickname = nickname;
    identityButton.textContent = nickname;
    cancelRename();
    sendPendingRename();
  }

  function takeoverFailed(failure) {
    startAfterTakeover = false;
    takeoverFailure = failure;
    publishMicActionState();
  }

  window.addEventListener('relay-microphone-local-state', (event) => {
    localPublisherActive = event.detail?.active === true;
    publishMicActionState();
  });

  window.addEventListener('relay-microphone-start-failed', (event) => {
    if (!startAfterTakeover) return;
    takeoverFailed({
      kind: 'start-failed',
      message: typeof event.detail?.message === 'string' ? event.detail.message : null,
    });
  });

  window.addEventListener('relay-mic-takeover-rejected', (event) => {
    const currentOwner = event.detail?.owner ?? owner();
    takeoverOwnerId = currentOwner?.id ?? null;
    takeoverFailed({
      kind: currentOwner ? 'owner-changed' : 'changed',
      ownerNickname: currentOwner?.nickname ?? null,
    });
  });

  window.addEventListener('relay-mic-busy', (event) => {
    const currentOwner = event.detail?.owner ?? owner();
    if (currentOwner && currentOwner.id !== participantId) showTakeover(currentOwner);
  });

  window.addEventListener('relay-microphone-started', () => {
    if (startAfterTakeover) hideTakeover();
  });

  identityButton.addEventListener('click', beginRename);
  identityInput.addEventListener('keydown', (event) => {
    // Enter and Escape while an input method composes belong to the composition.
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      commitRename();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancelRename();
    }
  });
  // The field's maxlength counts UTF-16 units, so an emoji spends two; the
  // name's limit is 32 characters (code points), as Relay counts them. The
  // field allows 64 units and is cut back here, outside a composition.
  function limitRenameLength() {
    const characters = Array.from(identityInput.value);
    if (characters.length > NICKNAME_MAX_CHARACTERS) {
      identityInput.value = characters.slice(0, NICKNAME_MAX_CHARACTERS).join('');
    }
  }
  identityInput.addEventListener('input', (event) => {
    if (!event.isComposing) limitRenameLength();
  });
  identityInput.addEventListener('compositionend', limitRenameLength);

  identityInput.addEventListener('blur', () => {
    if (!identityInput.hidden) commitRename();
  });

  publishMicActionState();
  publishPresenceState();
  connect().catch(scheduleReconnect);
})();