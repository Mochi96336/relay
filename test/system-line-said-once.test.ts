import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const liveStatus = read('public/live-status.js');
const recordingUi = read('public/recording-ui.js');
const iaCss = read('public/live-ia.css');
const html = read('public/index.html');

test('the Mic sentence follows the Mic\'s state, not the cause of its problem', () => {
  assert.match(liveStatus, /const micLive = mic\.state === 'live';/);
  // Listeners: a live Mic with a problem is still singing; a stopped one is stopped.
  assert.match(liveStatus, /if \(micProblem\) \{\s*return \{ title: owner, detail: t\(micLive \? 'voice\.singing' : 'voice\.interruptedOther'\) \};/);
  // A stopped Mic's own line says none of the voice arrives, not "not reliably".
  assert.match(liveStatus, /micLive \? 'voice\.mediaConnectedAudioStopped' : 'voice\.audioNotArriving'/);
});

test('the System line is left out only when the sentence already says the same thing', () => {
  assert.match(liveStatus, /'system\.attention\.mic-audio-stalled': \['voice\.interruptedYours', 'voice\.interruptedOther'\]/);
  assert.match(liveStatus, /'system\.attention\.mic-reconnecting': \['voice\.reconnectingYours', 'voice\.reconnecting'\]/);
  assert.match(liveStatus, /attentionRegion\.hidden = said;/);
  // A step the room finishes by itself is grey, whatever its severity.
  for (const key of ['backing-preparing', 'timing-calibrating', 'mic-reconnecting']) {
    assert.match(liveStatus, new RegExp(`'system\\.attention\\.${key}',`));
  }
  assert.match(iaCss, /#system-attention\[data-progress\] \.attention-link \{\s*color: var\(--muted\);/);
});

test('the line\'s colour is what it costs, from its own problem', () => {
  assert.match(iaCss, /#system-attention\[data-severity="warning"\] \.attention-link \{\s*color: #d8c8a9;/);
  assert.match(iaCss, /data-record-blocked-by="room-blocked"\], \[data-record-blocked-by="mic-audio-stalled"\]\) #system-attention \.attention-link \{\s*color: #ffaaa3;/);
  assert.match(recordingUi, /const LINE_BLOCKS = new Set\(\['mic-audio-stalled', 'room-blocked'\]\);/);
});

test('a Record blocked for a reason said elsewhere is the dimmed button, never words', () => {
  for (const reason of ['reconnecting', 'mix-not-active', 'timing-calibration-active', 'mic-required', 'mic-starting', 'mic-reconnecting', 'mic-audio-stalled', 'room-blocked']) {
    assert.match(recordingUi, new RegExp(`'${reason}',\\n`), reason);
  }
  assert.match(recordingUi, /function presentBlocked\(reason\) \{[\s\S]*?startButton\.hidden = false;\s*startButton\.disabled = true;/);
  assert.match(iaCss, /\.take-strip\[data-recording-slot="blocked"\] > #recording-status \{\s*display: none;/);
});

test('the System line sits in the Mic section, above the controls it affects', () => {
  assert.match(html, /<section id="system-attention"[\s\S]*?<\/section>\s*<details id="mic-live-control"/);
  assert.match(liveStatus, /function renderStaleHero\(\) \{[\s\S]*?title\.textContent = t\('voice\.connecting'\);/);
});
