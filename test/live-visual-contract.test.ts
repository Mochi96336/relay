import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/** Rules naming one of these ids in a paint layer change only how it looks. */
function paintsOnly(css: string, ids: RegExp) {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]*)\{([^}]*)\}/g)]
    .filter(([, selector]) => ids.test(selector))
    .every(([, , body]) => body.split(';').map((d) => d.trim()).filter(Boolean)
      .every((d) => /^(opacity|color)\s*:/.test(d)));
}

const composition = readFileSync(new URL('../public/live-composition.css', import.meta.url), 'utf8');
const layout = readFileSync(new URL('../public/live-p0-layout.css', import.meta.url), 'utf8');
const roomSoundCss = readFileSync(new URL('../public/room-sound-ui.css', import.meta.url), 'utf8');
const song = readFileSync(new URL('../public/song-surface.css', import.meta.url), 'utf8');
const songSurface = readFileSync(new URL('../public/song-surface.js', import.meta.url), 'utf8');
const state = readFileSync(new URL('../public/live-state.css', import.meta.url), 'utf8');
const presence = readFileSync(new URL('../public/mic-presence.js', import.meta.url), 'utf8');
const model = readFileSync(new URL('../public/mic-presence-model.js', import.meta.url), 'utf8');
const capture = readFileSync(new URL('../public/capture-worklet.js', import.meta.url), 'utf8');
const micAnalysis = readFileSync(new URL('../public/mic-visual-analysis-worker.js', import.meta.url), 'utf8');
const liveStatus = readFileSync(new URL('../public/live-status.js', import.meta.url), 'utf8');
const liveIa = readFileSync(new URL('../public/live-ia.js', import.meta.url), 'utf8');
const actions = readFileSync(new URL('../public/action-language.css', import.meta.url), 'utf8');

test('holder YouTube stays real, compact and above a usable embedded-player floor', () => {
  assert.match(composition, /\.youtube-player-shell \{[\s\S]*?width: 100%;[\s\S]*?min-height: 200px;[\s\S]*?aspect-ratio: 16 \/ 9;/);
  assert.match(composition, /\.youtube-player-shell iframe \{[\s\S]*?width: 100%;[\s\S]*?height: 100%;[\s\S]*?min-height: 200px;/);
});

test('observer Song is a compact room snapshot because it does not host YouTube transport', () => {
  assert.match(song, /\.song-observer \{[\s\S]*?min-height: 92px;/);
  assert.match(song, /grid-template-columns: 92px minmax\(0, 1fr\);/);
  assert.match(song, /data-playback-role="observer"[\s\S]*?\.youtube-player-shell/);
});

test('playback holder compresses song identity into the heading row above the real YouTube controls', () => {
  assert.match(song, /\.song-heading-title \{[\s\S]*?flex: 1;[\s\S]*?text-overflow: ellipsis;[\s\S]*?white-space: nowrap;[\s\S]*?font-size: var\(--font-support\);/);
  assert.match(songSurface, /const metadataMode = observerMode \|\| holderWithSong;/);
  assert.match(songSurface, /setHidden\(headingTitle, !\(holderWithSong \|\| choirLocalFollower\)\);/);
  assert.match(songSurface, /setHidden\(observer, !observerMode \|\| choirLocalFollower\);/);
  assert.doesNotMatch(song, /data-playback-role="holder"\] \.song-observer/);
});

test('holder Change song is a 44 px word like Lyrics, not tiny utility text or a capsule', () => {
  // A word like Lyrics, with the same 44 px reach: no capsule (DESIGN §3).
  assert.match(song, /#show-song-lyrics,\s*#change-youtube \{[^}]*?min-height: 44px;/);
  assert.doesNotMatch(song, /#change-youtube \{[^}]*?(border|border-radius|padding):/);
  assert.match(song, /\.youtube-form\[hidden\] \{ display: none; \}/);
  assert.match(song, /data-playback-role="holder"\]\[data-song-editing="false"\] \.youtube-form[\s\S]*?display: none;/);
});

test('Room Mic is one centered full-bleed envelope drawn at its own size from a measured history', () => {
  assert.match(composition, /\.voice-input-evidence \{[\s\S]*?width: 100vw;[\s\S]*?margin: var\(--space-related\) calc\(50% - 50vw\) 2px;/);
  assert.match(composition, /\.voice-input-meter \{[\s\S]*?width: 100%;[\s\S]*?max-width: none;[\s\S]*?height: 56px;/);
  assert.match(composition, /-webkit-mask-image: linear-gradient\(to right, transparent 0%, #000 6%, #000 94%, transparent 100%\);/);
  assert.match(composition, /mask-image: linear-gradient\(to right, transparent 0%, #000 6%, #000 94%, transparent 100%\);/);
  assert.doesNotMatch(composition, /\.voice-input-meter\s*\{[\s\S]{0,180}?width:\s*min\(100%,\s*(?:320|310)px\)/);
  assert.match(composition, /\.voice-presence-baseline/);
  assert.match(composition, /\.voice-presence-wave/);
  assert.match(model, /MIC_PRESENCE_SLICE_COUNT = 20/);
  assert.match(model, /MIC_PRESENCE_BAND_COUNT = 5/);
  assert.match(model, /export function centerOriginX/);
  // Drawn in pixels at the band's measured size, never stretched: a slot
  // every 9 px (20 on a phone), more of the past on a wider band.
  assert.match(presence, /const PX_PER_SLOT = 9;/);
  assert.match(presence, /centerY = height \/ 2;/);
  assert.match(presence, /svg\?\.setAttribute\('viewBox', `0 0 \$\{width\} \$\{height\}`\);/);
  assert.match(presence, /new ResizeObserver\(measure\)\.observe\(meter\)/);
  assert.match(presence, /const wavelength = density > 0 \? RIPPLE_REFERENCE_PX \/ density : 0;/,
    'a note ripples at one spacing in pixels on every screen');
  assert.match(presence, /smooth\(upper\)/);
  assert.match(liveStatus, /MIC_PRESENCE_TELEMETRY_INTERVAL_MS = 80/);
  assert.match(presence, /bands\.length !== MIC_PRESENCE_BAND_COUNT/);
  assert.doesNotMatch(composition, /grid-template-columns: repeat\(10/);
  assert.doesNotMatch(presence, /voice-presence-slice|voice-presence-shape|voice-presence-band/);
});

test('visible Room Mic waveform never consumes local capture events directly', () => {
  assert.doesNotMatch(presence, /localActive|localStaleTimer|LOCAL_EVIDENCE_STALE_MS/);
  assert.match(presence, /relay-room-mic-presence/);
});

test('Room Mic evidence expires when authoritative telemetry stops instead of freezing forever', () => {
  assert.match(presence, /const STALE_MS = 320;/);
  assert.match(presence, /staleTimer = setTimeout/);
  assert.match(presence, /if \(sourceKey === source\) resetVoice\(\);/);
});

test('frequency evidence remains truthful timbre data and is not painted as fake pitch', () => {
  assert.match(micAnalysis, /SPECTRUM_FFT_SIZE = 512/);
  assert.match(micAnalysis, /\[80, 250\]/);
  assert.match(micAnalysis, /\[2000, 4000\]/);
  assert.match(micAnalysis, /function measureSpectrumBands\(\)/);
  assert.doesNotMatch(capture, /runFft|measureSpectrumBands|measureF0|F0_YIN_THRESHOLD/);
  assert.match(composition, /not[\s\S]*presented as musical pitch until a real F0 estimate exists/);
  assert.doesNotMatch(presence, /WebSocket|mix-health/);
  // Animation frames only ease the drawn band toward the latest measured
  // shape, or light / put out the line on a change of the Mic, and stop once
  // there; no motion exists without a measurement or a state change.
  assert.match(presence, /if \(animationFrame && \(easing \|\| \(lighting > 0 && lighting < 1\) \|\| dousing < 1\)\) schedule\(\);/);
  // The line is continuous through the Mic's life: the light starts as wide
  // as Take Mic's label, withdraws to the centre when the Mic is put down, and
  // Take Mic opens only after; the band's line has the free line's ink.
  assert.match(presence, /const label = before === 'free' && takeLineShown\(\);\s+igniteFrom = label \? Math\.min\(labelReach, centerX\) : 0;/);
  assert.match(presence, /dousedAt = name === 'draining' && ignitedAt !== null \? now\(\) : null;/);
  assert.match(presence, /&& tick \* SLOT_MS >= IGNITE_MS;/);
  const actions = readFileSync(new URL('../public/action-language.css', import.meta.url), 'utf8');
  assert.match(actions, /\.voice-presence-baseline \{ stroke: rgba\(238, 234, 226, \.22\); \}/);
  assert.match(actions, /background: rgba\(238, 234, 226, \.22\);/, 'the free line uses the same ink');
  // The band alone decides which line the stage shows, through plain body
  // attributes (Safari did not re-match the :has() rules): the buttons hear
  // the room on another connection, up to 250 ms apart. Take Mic waits while
  // the band is still live, and the band's dim line holds the place while it
  // is still free but Take Mic has gone.
  assert.match(presence, /document\.body\.dataset\.micLine = name;/);
  assert.match(presence, /document\.body\.dataset\.takeLine = on \? 'on' : 'off';/);
  assert.match(actions, /body:is\(\[data-mic-line="starting"\], \[data-mic-line="live"\], \[data-mic-line="draining"\]\) #start-publisher:not\(\[data-presence-label\]\) \{\s*display: none !important;/);
  assert.match(actions, /body\[data-mic-line="free"\]\[data-take-line="off"\] \.performance-stage > \.voice-input-evidence \{\s*display: flex;/);
  assert.doesNotMatch(actions, /:has\(\.voice-input-meter\[data-phase="(?:starting|live|draining|free)"\]\)|:has\(\.voice-input-meter:is/);
  assert.equal(presence.match(/animationFrame\(draw\)/g)?.length, 1);
  assert.doesNotMatch(state, /@keyframes|voice-breathe|preparing-pulse/);
  assert.doesNotMatch(composition, /@keyframes|voice-breathe|preparing-pulse/);
});

test('new Mic evidence stays at exact center while one stored history mirrors outward', () => {
  assert.match(model, /const newestIndex = safeCount - 1/);
  assert.match(model, /left: safeWidth \/ 2 - distance/);
  assert.match(model, /right: safeWidth \/ 2 \+ distance/);
  assert.match(model, /const next = \[\.\.\.previous, createPresenceSlice/);
  // Both halves are drawn from the one history, the newest slice shared at the centre.
  assert.match(presence, /\[\.\.\.half\(-1\)\.reverse\(\), \.\.\.half\(1\)\.slice\(1\)\]/);
});

test('performance actions stay in Sing -> Record -> Adjust -> Review order', () => {
  assert.match(composition, /\.performance-stage > \.take-strip \{ order: 5 !important; \}/);
  assert.match(composition, /\.performance-stage > \.mic-live-control \{ order: 6 !important; \}/);
  assert.doesNotMatch(liveIa, /performanceStage\.insertBefore\(lastTake|append(?:Child)?\(lastTake/);
  assert.match(actions, /#start-recording \{[\s\S]*?border: 0;[\s\S]*?background: transparent;/);
  assert.match(composition, /#start-recording:not\(:disabled\)::before[\s\S]*?background:#d8a5a1/);
});

test('recording morphs in place and hides the previous Take until the current Take ends', () => {
  assert.match(composition, /\.take-strip\[data-take-state="recording"\][\s\S]*?grid-template-columns:auto auto/);
  assert.match(composition, /data-take-state="recording"[\s\S]*?#recording-status[\s\S]*?grid-column:1/);
  assert.match(composition, /:has\(\.take-strip\[data-take-state="recording"\]\)[\s\S]*?\.recent-take[\s\S]*?display:none/);
  assert.doesNotMatch(composition, /#stop-recording:not\(:disabled\)::before/);
});

test('Room Mic presence is visible to listeners and self owners through the same room projection', () => {
  assert.match(state, /body\[data-self-mic="live"\] \.voice-copy strong/);
  assert.match(state, /body\[data-self-mic="live"\] \.voice-copy strong \{[\s\S]*?font-size: var\(--font-display\)/);
  assert.match(state, /\.voice-input-evidence \{[\s\S]*?display: none;/);
  assert.match(state, /body\[data-self-mic="live"\] \.voice-presence-wave[\s\S]*?stroke: rgba\(247, 244, 237, \.82\);/);
  assert.match(presence, /`room:\$\{detail\.ownerId\}:\$\{generation\}`/);
  assert.doesNotMatch(presence, /if \(localActive\) return;/);
});

test('forced Room sound state keeps the same rail geometry and changes appearance only', () => {
  assert.doesNotMatch(composition, /\.local-sound-control|#listen-gain-value/,
    'formal composition must not regain Room sound rail geometry');
  assert.match(layout, /#listen-adjust-state,[\s\S]*?#listen-note \{[\s\S]*?position:\s*absolute/);
  assert.match(roomSoundCss, /body\[data-listen="mic-muted"\] :is\(#listen-gain, #listen-toggle, #listen-gain-value\),[\s\S]*?opacity:\s*\.46/);
  assert.doesNotMatch(roomSoundCss, /#listen-adjust-state/, 'state paint must not regain geometry ownership');
  assert.ok(paintsOnly(roomSoundCss, /#listen-gain-value/), 'state paint must not regain geometry ownership');
});

test('Record, Stop, the People name and Done reach 44 px both ways (DESIGN §10)', () => {
  const style = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  const ia = readFileSync(new URL('../public/live-ia.css', import.meta.url), 'utf8');
  for (const [css, selector] of [
    [actions, '#start-recording'],
    [actions, '#stop-recording:not(:disabled)'],
    [style, '.identity-name'],
    [ia, '.panel-done'],
  ] as const) {
    const at = css.indexOf(`${selector} {`);
    assert.notEqual(at, -1, selector);
    const body = css.slice(at, css.indexOf('}', at));
    assert.match(body, /min-width: 44px;/, selector);
    assert.match(body, /min-height: 44px;/, selector);
  }
  // Wider than its word, each keeps its text on the edge it sits on.
  assert.match(actions, /#start-recording \{[^}]*?text-align: left;/);
  assert.match(ia, /\.panel-done \{[^}]*?text-align: right;/);
});

test('Chinese keeps the font\'s own spacing where Latin text is tracked', () => {
  const style = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  const all = ['style', 'live-composition', 'song-surface', 'local-file', 'take-history', 'people-ui', 'system-details']
    .map((name) => readFileSync(new URL(`../public/${name}.css`, import.meta.url), 'utf8')).join('\n');
  const reset = style.match(/:lang\(zh\) :is\(([^)]*)\) \{\s*letter-spacing: normal;/)?.[1] ?? '';
  const covered = reset.split(',').map((s) => s.trim()).filter(Boolean);
  // Every text rule with its own tracking is reset in Chinese. The room mark
  // (Relay) and the ••• glyph are not words in a locale.
  const tracked = [...all.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{[^}]*letter-spacing:\s*(?![\s]|normal)[^;]+;/g)]
    .flatMap(([, selector]) => selector.split(',').map((s) => s.trim()))
    .filter((s) => !/room-mark|:lang/.test(s));
  for (const selector of tracked) assert.ok(covered.includes(selector), `${selector} keeps its tracking in Chinese`);
});
