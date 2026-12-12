import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('browser Take controls no longer participate in the audio pipeline', async () => {
  const source = await readFile(new URL('../public/recorder.js', import.meta.url), 'utf8');

  assert.match(source, /import '\.\/take-history\.js'/);
  assert.match(source, /type:\s*'take-status-request'/);
  assert.match(source, /type:\s*'start-take'/);
  assert.match(source, /type:\s*'stop-take'/);
  assert.match(source, /message\.type === 'take-status'/);
  assert.match(source, /sendParticipantAuthentication/);
  assert.match(source, /participant-auth\.js/);
  assert.doesNotMatch(source, /params\.set\('cap',/);

  assert.doesNotMatch(source, /MediaRecorder/);
  assert.doesNotMatch(source, /AudioContext|AudioWorkletNode|createMediaStreamDestination/);
  assert.doesNotMatch(source, /role:\s*'monitor'/);
  assert.doesNotMatch(source, /binaryType|ArrayBuffer|Int16Array/);
  assert.doesNotMatch(source, /playback-worklet/);
});

test('browser reconnects to TakeSession state instead of coupling recording lifetime to its socket', async () => {
  const source = await readFile(new URL('../public/recorder.js', import.meta.url), 'utf8');

  assert.match(source, /function scheduleReconnect/);
  assert.match(source, /next\.send\(JSON\.stringify\(\{ type: 'take-status-request' \}\)\)/);

  // Target the established-socket close handler, not the pre-open close listener
  // that rejects a failed opening handshake.
  const closeStart = source.indexOf("next.addEventListener('close', () => {");
  const buttonStart = source.indexOf("recordButton?.addEventListener('click'", closeStart);
  assert.ok(closeStart >= 0 && buttonStart > closeStart);
  const closeSection = source.slice(closeStart, buttonStart);
  assert.match(closeSection, /scheduleReconnect\(\)/);
  assert.doesNotMatch(closeSection, /stop-take|mediaRecorder|stopRecording/);
});

test('Take control connection recovers when the socket closes before opening', async () => {
  const source = await readFile(new URL('../public/recorder.js', import.meta.url), 'utf8');

  assert.match(source, /const onClose = \(\) => settle\(reject, new Error\('Take WebSocket closed before opening\.'\)\)/,
    'pre-open close must settle the pending connection instead of hanging forever');
  assert.match(source, /next\.addEventListener\('close', onClose\)/,
    'the close listener must be installed before awaiting the opening handshake');
  assert.match(source, /catch \(error\) \{[\s\S]*if \(socket === next\) socket = null;[\s\S]*throw error;/,
    'a failed opening handshake must release the stranded socket so reconnect can create a replacement');
});

test('durable Take history keeps Live compact and reuses one review player in a secondary sheet', async () => {
  const recorder = await readFile(new URL('../public/recorder.js', import.meta.url), 'utf8');
  const history = await readFile(new URL('../public/take-history.js', import.meta.url), 'utf8');
  const historyCss = await readFile(new URL('../public/take-history.css', import.meta.url), 'utf8');
  const model = await readFile(new URL('../public/take-history-model.js', import.meta.url), 'utf8');
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');

  assert.match(recorder, /new CustomEvent\('relay-take-status', \{ detail: status \}\)/);
  assert.match(history, /import \{ groupHistory, historyFromStatus \} from '\.\/take-history-model\.js'/);
  assert.match(model, /Array\.isArray\(status\?\.history\)/);
  assert.match(model, /export function groupHistory/);
  assert.match(model, /`song:\$\{videoId\}`/);
  assert.match(history, /i\.ytimg\.com\/vi\/\$\{[^}]+\}\/mqdefault\.jpg/);
  assert.match(history, /t\('takeHistory\.group\.voice'\)/);
  assert.match(history, /t\('takeHistory\.group\.recovered'\)/);
  assert.match(history, /panel\.id = 'take-history-panel'/,
    'full history belongs to a secondary sheet rather than the Live performance flow');
  assert.match(historyCss, /\.take-history-panel\[open\][\s\S]*?position: fixed;/);
  // The sticky heading sticks below the sheet's top padding, so the sheet has
  // none: the heading pads itself and nothing scrolled shows above it.
  assert.match(historyCss, /\.take-history-sheet \{[^}]*?padding: 0 var\(--space-gutter\)/);
  assert.match(historyCss, /\.take-history-panel-heading \{[^}]*?position: sticky;[^}]*?padding-top: var\(--space-group\);/);
  // Where the screen is tall enough, only the list scrolls.
  assert.match(historyCss, /@media \(min-height: 560px\) \{[\s\S]*?\.take-history-panel\[open\] > \.take-history-sheet \{[^}]*?overflow: hidden;[\s\S]*?\.take-history-groups \{[^}]*?overflow-y: auto;/);
  assert.match(history, /root\.classList\.add\('recent-take'\)/,
    'Live retains only a compact latest-Take continuation');
  assert.match(history, /recentButton\.textContent = t\('takeHistory\.last'/);
  assert.match(history, /recordingPlayer\.src = href/);
  assert.match(history, /if \(panel\.open && currentArtifactHref !== href\) \{\s*recordingPlayer\.pause\(\);\s*recordingPlayer\.src = href;/,
    'a closed history sheet must not fetch the selected WAV');
  assert.match(history, /panel\.addEventListener\('toggle', \(\) => \{[^}]*if \(panel\.open\) renderSelection\(\);/,
    'opening history loads the selected Take into the player');
  assert.match(history, /const name = `relay-take-\$\{shortTakeId\(entry\.takeId\)\}`/);
  assert.match(history, /setDownload\(recordingDownload, href, `\$\{name\}\.wav`, t\('takeHistory\.download'\)\)/);
  assert.match(history, /selectedTakeId = status\.take\.takeId/,
    'a newly finalized Take becomes the comparison target immediately');
  assert.match(history, /status\.take\.takeId !== lastReadyTakeId\) \{\s*lastReadyTakeId = status\.take\.takeId;\s*selectedTakeId = status\.take\.takeId;/,
    'a replayed ready snapshot (every recorder reconnect) keeps the Take being reviewed');
  assert.match(history, /takeBusy = status\?\.lifecycle === 'recording' \|\| status\?\.lifecycle === 'finalizing'/);
  assert.equal((history.match(/new Intl\.DateTimeFormat\(/g) ?? []).length, 1,
    'Take times share one formatter per locale and day form');
  assert.match(history, /if \(!format\) \{[\s\S]*?new Intl\.DateTimeFormat\([\s\S]*?recordedAtFormats\.set\(key, format\);/);
  assert.match(history, /if \(listKey !== builtListKey\) \{[\s\S]*?groupsNode\.replaceChildren\(/,
    'a replayed snapshot keeps the history list instead of rebuilding every row');
  assert.match(history, /const listKey = `\$\{intlLocale\(\)\}\|\$\{new Date\(\)\.toDateString\(\)\}\|\$\{JSON\.stringify\(historyEntries\)\}`/);
  assert.match(history, /if \(!recordingPlayer\.paused\) recordingPlayer\.pause\(\)/,
    'history review must stop while a new Take is recording or finalizing');
  assert.doesNotMatch(history, /legacyToggle\?\.remove\(\)/,
    'the Live latest-Take entry remains the route into history');
  assert.doesNotMatch(history, /createElement\('audio'\)/,
    'history must reuse the one existing review player');
  assert.equal((html.match(/<audio\b/g) ?? []).length, 1,
    'Relay must expose exactly one Take review player');
  // The browser's own player is not shown: its look is the browser's, and its
  // menu repeats Download. The page's transport drives the same <audio>.
  assert.match(html, /<audio id="recording-player" preload="metadata"><\/audio>/);
  assert.doesNotMatch(html, /<audio\b[^>]*\bcontrols\b/);
  assert.match(html, /id="take-transport" class="media-transport"[\s\S]*?id="take-play" class="media-transport-play"[\s\S]*?class="media-transport-wave media-transport-wave-played"[\s\S]*?id="take-seek" class="media-transport-seek"[\s\S]*?id="take-time" class="media-transport-remaining"/);
  // Both sounds go through the one transport module; the Take's shape comes
  // from the Relay, the local file's from this phone.
  assert.match(history, /mountMediaTransport\(transport,/);
  assert.match(history, /\.replace\(\/\\\.wav\$\/, '\/shape'\)/);
  const localUi = await readFile(new URL('../public/local-file-ui.js', import.meta.url), 'utf8');
  assert.match(localUi, /mountMediaTransport\(transport,/);
  assert.match(localUi, /shapeFromFile\(file\)/);
  assert.match(html, /class="local-file-transport media-transport"/,
    'the local file plays through the same transport look');
  // Holding a Mic, the button refuses before play(): nothing reaches the Mic.
  assert.match(history, /if \(phoneOwnsMic\(\)\) \{\s*reviewNoticeKind = 'release';\s*renderNotice\(\);\s*return;\s*\}\s*if \(!recordingPlayer\.getAttribute\('src'\)\) return;\s*recordingPlayer\.play\(\)/);
  assert.match(html, /id="download-recording"[^>]*download[^>]*data-i18n="take\.download"[^>]*>Download WAV<\/a>/);
  assert.doesNotMatch(`${history}\n${model}`, /new WebSocket|start-take|stop-take|product-status/,
    'history review must not reconstruct Take or product authority');
  assert.doesNotMatch(history, /window\.open|location\.href\s*=/);
});

test('Take History panel uses recording language while the compact entry keeps Last take wording', async () => {
  const history = await readFile(new URL('../public/take-history.js', import.meta.url), 'utf8');
  const copy = await readFile(new URL('../public/live-i18n.js', import.meta.url), 'utf8');

  assert.match(history, /t\('takeHistory\.summary'\)/);
  assert.match(history, /t\('takeHistory\.panelAria'\)/);
  assert.match(history, /t\('takeHistory\.selectedPlaybackAria'\)/);
  assert.match(history, /t\('takeHistory\.notice\.release'\)/);
  assert.match(history, /t\('takeHistory\.download'\)/);
  assert.match(history, /t\('takeHistory\.last'/);
  assert.doesNotMatch(history, /localCopy\(/);

  assert.match(copy, /'takeHistory\.summary': 'Recordings'/);
  assert.match(copy, /'takeHistory\.summary': '錄音'/);
  assert.match(copy, /'takeHistory\.panelAria': 'Recording history'/);
  assert.match(copy, /'takeHistory\.panelAria': '錄音紀錄'/);
  assert.match(copy, /'takeHistory\.selectedPlaybackAria': 'Selected recording playback'/);
  assert.match(copy, /'takeHistory\.selectedPlaybackAria': '所選錄音播放'/);
  assert.match(copy, /'takeHistory\.notice\.release': 'No playback while you hold the mic\.'/);
  assert.match(copy, /'takeHistory\.notice\.release': '拿著 Mic 時不能播放錄音。'/);
  assert.match(copy, /'takeHistory\.download': 'Download recording'/);
  assert.match(copy, /'takeHistory\.download': '下載錄音'/);
  assert.match(copy, /'takeHistory\.last': 'Last take · \{duration\}'/);
  assert.match(copy, /'takeHistory\.last': '上一段錄音 · \{duration\}'/);
  assert.doesNotMatch(history, /verdictLabel|qualityVerdict\)/,
    'recording history must not present technical capture quality as a user rating');
});

test('Take review feedback guard belongs to history and composes local Mic with room ownership', async () => {
  const recorder = await readFile(new URL('../public/recorder.js', import.meta.url), 'utf8');
  const history = await readFile(new URL('../public/take-history.js', import.meta.url), 'utf8');

  assert.match(history, /let localMicActive = false/);
  assert.match(history, /let roomMicActive = false/);
  assert.match(history, /relay-microphone-local-state/);
  assert.match(history, /localMicActive = event\.detail\?\.active === true/);
  assert.match(history, /relay-session-status/);
  assert.match(history, /ownerId === participantId/);
  assert.match(history, /relay-request-session-status/);
  assert.match(history, /function phoneOwnsMic\(\) \{[\s\S]*return localMicActive \|\| roomMicActive \|\| secondaryCapturePending \|\| secondaryJoined\s*\|\| \(roomSecondaryId !== null && roomSecondaryId === window\.relayParticipantId\);[\s\S]*\}/);
  assert.match(history, /relay-room-second-mic/, 'a sibling tab learns the second Mic seat from the narrow live-status event');
  assert.match(history, /relay-request-room-second-mic/);
  assert.doesNotMatch(history, /relayActiveRole/);
  assert.doesNotMatch(recorder, /relay-session-status|relay-microphone-local-state/,
    'recorder lifecycle must no longer own review feedback state');
});

test('Take review playback isolates itself from live Room sound and stops with its sheet', async () => {
  const history = await readFile(new URL('../public/take-history.js', import.meta.url), 'utf8');
  const listen = await readFile(new URL('../public/listen.js', import.meta.url), 'utf8');

  assert.match(history, /new CustomEvent\('relay-take-review-playback'/);
  assert.match(history, /recordingPlayer\.addEventListener\('play'[\s\S]*dispatchReviewPlayback\(true\)/);
  assert.match(history, /recordingPlayer\.addEventListener\('pause', \(\) => dispatchReviewPlayback\(false\)\)/);
  assert.match(history, /panel\.addEventListener\('toggle'[\s\S]*!panel\.open[\s\S]*recordingPlayer\.pause\(\)/,
    'closing Take history, including when System replaces it, must stop review audio');
  assert.match(listen, /let takeReviewForcedMuted = false/);
  assert.match(listen, /effectiveMuted\(\)[\s\S]*takeReviewForcedMuted/);
  assert.match(listen, /relay-take-review-playback/);
  assert.match(listen, /setTakeReviewForcedMute\(event\.detail\?\.active === true\)/);
  assert.doesNotMatch(history, /listen-toggle|listen-gain|userMuted/,
    'Take history must request isolation without mutating the user\'s Room sound controls');
});
