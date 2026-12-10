/**
 * The build this page was served with (relay-build.ts), from the HTML Relay
 * wrote it into. Read once: it describes the code already running.
 */
const loadedBuild = typeof document === 'undefined'
  ? null
  : document.querySelector('meta[name="relay-build"]')?.getAttribute('content') || null;

// The Relay build last announced as differing from this page's; null while
// the Relay serves this page's build (again, after a rollback).
let announcedBuild = null;

/**
 * Sends the private browser capability inside the established WebSocket rather
 * than in its request URL. Reverse proxies and tunnel access logs commonly
 * retain request URLs; application messages stay inside the upgraded channel.
 */
function participantAuthenticationPayload() {
  const participantId = typeof window.relayParticipantId === 'string'
    ? window.relayParticipantId.trim()
    : '';
  const capability = typeof window.relayParticipantCapability === 'string'
    ? window.relayParticipantCapability.trim()
    : '';
  const nickname = typeof window.relayNickname === 'string'
    ? window.relayNickname.trim()
    : '';
  if (!participantId || !capability || !nickname) return null;
  const payload = {
    type: 'participant-authenticate',
    participantId,
    capability,
    nickname,
  };
  if (loadedBuild) payload.build = loadedBuild;
  return payload;
}

/**
 * Every Relay socket authenticates here, so this is the one place that
 * notices a page left open across a Relay update (#487). It announces each
 * new build once and never reloads by itself: the user may be singing or
 * recording. Every reconnect is compared again: a Relay rolled back to this
 * page's build takes the announcement back.
 */
function watchRelayBuild(socket) {
  if (!loadedBuild || typeof socket.addEventListener !== 'function') return;
  const onMessage = (event) => {
    if (typeof event.data !== 'string' || !event.data.includes('"participant-authenticated"')) return;
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (message?.type !== 'participant-authenticated') return;
    socket.removeEventListener('message', onMessage);
    // A Relay from before builds existed sends none: nothing to compare.
    if (typeof message.build !== 'string' || message.build === announcedBuild) return;
    if (message.build === loadedBuild) {
      if (announcedBuild === null) return;
      announcedBuild = null;
      window.relayPageOutdated = null;
      window.dispatchEvent(new CustomEvent('relay-page-current'));
      return;
    }
    announcedBuild = message.build;
    const detail = { pageBuild: loadedBuild, relayBuild: message.build };
    // Kept: a listener that loads later reads it here.
    window.relayPageOutdated = detail;
    window.dispatchEvent(new CustomEvent('relay-page-outdated', { detail }));
  };
  socket.addEventListener('message', onMessage);
}

export function sendParticipantAuthentication(socket) {
  const payload = participantAuthenticationPayload();
  if (!payload || !socket || typeof socket.send !== 'function') return false;
  watchRelayBuild(socket);
  socket.send(JSON.stringify(payload));
  return true;
}
