import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  functionCode,
  readSourceContract,
  sourceCode,
  variableInitializerCode,
} from './support/source-contract.js';

const app = readSourceContract('public/app.js');
const server = readSourceContract('src/server.ts');
const liveStatus = readSourceContract('public/live-status.js');
const presence = readSourceContract('public/mic-presence.js');
const stateCss = readFileSync(new URL('../public/live-state.css', import.meta.url), 'utf8');

const appCode = sourceCode(app);
const liveStatusCode = sourceCode(liveStatus);
const presenceCode = sourceCode(presence);

test('local capture telemetry draws only the holder\'s own band, and only while the room confirms it', () => {
  // Graph behavior tests verify the actual Worker URL/configuration; the page
  // keeps telemetry projection while its graph owns the visualization resource.
  assert.match(appCode, /createMicCaptureGraph/);
  assert.match(appCode, /parseMicVisualAnalysis/);
  assert.match(appCode, /pitchConfidence/);
  assert.match(appCode, /dispatchRelayEvent\('relay-local-mic-level'/);
  // The holder sees its own voice without a control round trip (~310 ms);
  // the room's copy of that voice only confirms the room is receiving it.
  const takeLocal = functionCode(presence, 'takeLocal');
  assert.match(takeLocal, /if \(!ownVoice\(\) \|\| detail\?\.active !== true\) return;/);
  assert.match(takeLocal, /if \(!roomConfirms\(at\)\) \{[\s\S]*?push\(empty\(\)\);[\s\S]*?return;/);
  assert.match(presenceCode, /if \(ownVoice\(\)\) \{ roomAt = now\(\); return; \}/,
    'the room\'s copy of this phone\'s own voice is never drawn a second time');
});

test('Room Mic telemetry is accepted only from current authenticated Mic owner and generation', () => {
  const commands = variableInitializerCode(server, 'commandProtocol');
  const handlerStart = commands.indexOf('micPresenceTelemetry: (socket, payload) => {');
  const parsePresence = commands.indexOf('const presence = parseMicPresenceTelemetry(payload);', handlerStart);
  const ownerFence = commands.indexOf('socket.participantId !== participants.micOwnerId', parsePresence);
  const mediaOwnerFence = commands.indexOf('socket.participantId !== micRuntime.mediaOwnerId', ownerFence);
  const generationFence = commands.indexOf('presence.captureGeneration !== micRuntime.mediaGeneration', mediaOwnerFence);
  const streamingFence = commands.indexOf('!micStreaming(nowMs)', generationFence);
  const rateLimit = commands.indexOf('nowMs - socket.micPresenceTelemetryAt! < 60', streamingFence);
  const broadcast = commands.indexOf("type: 'room-mic-presence'", rateLimit);

  assert.ok(handlerStart >= 0, 'Mic presence command handler must stay inside commandProtocol');
  assert.ok(parsePresence > handlerStart, 'telemetry must be parsed before authority checks consume it');
  assert.ok(ownerFence > parsePresence, 'participant Mic ownership must fence telemetry first');
  assert.ok(mediaOwnerFence > ownerFence, 'current media owner must agree with participant authority');
  assert.ok(generationFence > mediaOwnerFence, 'capture generation must agree with current media authority');
  assert.ok(streamingFence > generationFence, 'only currently streaming Mic evidence may be published');
  assert.ok(rateLimit > streamingFence, 'accepted evidence must remain rate-limited');
  assert.ok(broadcast > rateLimit, 'Room Mic presence may broadcast only after all acceptance fences');
});

test('singer publishes Room Mic evidence through the room status path', () => {
  assert.match(liveStatusCode, /MIC_PRESENCE_TELEMETRY_INTERVAL_MS = 80/);
  assert.match(liveStatusCode, /window\.addEventListener\('relay-local-mic-level'/);
  assert.match(liveStatusCode, /type: 'mic-presence-telemetry'/);
  assert.match(liveStatusCode, /captureGeneration/);
});

test('visible waveform has one semantic source category for remote and self owners', () => {
  assert.match(liveStatusCode, /message\.type === 'room-mic-presence'/);
  assert.match(liveStatusCode, /relay-room-mic-presence/);
  assert.match(presenceCode, /window\.addEventListener\('relay-room-mic-presence'/);
  assert.match(presenceCode, /room:\$\{detail\.ownerId\}:\$\{generation\}/);
  assert.doesNotMatch(presenceCode, /localActive|if \(localActive\) return/);
  assert.match(stateCss, /body\[data-room-mic="live"\] \.voice-input-evidence[\s\S]*?display: flex;/);
});

test('owner or generation change and stale Room Mic evidence clear the old visual tail', () => {
  const renderRoomMicState = functionCode(liveStatus, 'renderRoomMicState');
  assert.match(renderRoomMicState, /const ownerChanged = ownerId !== roomMicOwnerId/);
  assert.match(renderRoomMicState, /if \(!live \|\| ownerChanged\)/);

  const append = functionCode(presence, 'append');
  // A new voice flows in while the last one flows out: the slots stay, the
  // floor and pitch history start over.
  assert.match(append, /if \(source !== sourceKey\) resetVoice\(source, \{ keepSlots: true \}\)/);
  assert.match(append, /staleTimer = setTimeout\([\s\S]*?if \(sourceKey === source\) resetVoice\(\);[\s\S]*?STALE_MS\)/);

  const eventStart = presenceCode.indexOf("window.addEventListener('relay-room-mic-presence'");
  const eventEnd = presenceCode.indexOf("window.addEventListener('relay-local-mic-level'", eventStart);
  assert.ok(eventStart >= 0 && eventEnd > eventStart, 'Room Mic presence event handler must stay structurally identifiable');
  const eventBody = presenceCode.slice(eventStart, eventEnd);
  assert.match(eventBody, /if \(detail\.active !== true\) return;/);
  assert.match(eventBody, /if \(!authority\.live \|\| detail\.ownerId !== authority\.ownerId\) return;/,
    'only the authoritative live owner draws');
});

test('center-origin production renderer mirrors one history and never uses five bands as pitch', () => {
  const half = functionCode(presence, 'half');
  assert.match(half, /here\.density/, 'pitch density, not the five bands, shapes the ripple');
  assert.match(half, /Math\.cos\(phase\)/, 'a ripple crest, not a notch, sits at the centre');

  const targets = functionCode(presence, 'targets');
  assert.match(targets, /half\(-1\)\.reverse\(\)/);
  assert.match(targets, /half\(1\)\.slice\(1\)/);
  assert.doesNotMatch(presenceCode, /centroid/);
});

test('easing frames reuse the wave of unchanged slots at an unchanged size', () => {
  const targets = functionCode(presence, 'targets');
  assert.match(targets, /if \(goalCache && goalFor\.slots === slots && goalFor\.width === width && goalFor\.height === height\) return goalCache;/);
  assert.match(targets, /goalFor = \{ slots, width, height \};/);
  // The cache keys on the slots array itself: a slot changed in place would
  // leave a stale wave on screen.
  assert.doesNotMatch(presenceCode, /slots\[[^\]]+\]\s*=[^=]|slots\.(push|pop|shift|unshift|splice|fill|sort|reverse|copyWithin)\(/);
  assert.doesNotMatch(presenceCode, /(here|next|slot)\.(level|density|strength)\s*=[^=]/);
});
