import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('locale stays local to this phone and switches without navigation', () => {
  const i18n = read('public/i18n.js');
  assert.equal(i18n.includes('relay.locale.v1'), true);
  assert.equal(i18n.includes('navigator.languages'), true);
  assert.equal(i18n.includes('relay-locale-changed'), true);
  assert.equal(i18n.includes('location.reload'), false);
  assert.equal(i18n.includes('WebSocket'), false);
});

test('locale loads before product runtimes and remains a header secondary control', () => {
  const html = read('public/index.html');
  const locale = html.indexOf('<script src="/i18n.js"></script>');
  const presence = html.indexOf('src="/presence.js"');
  assert.ok(locale >= 0);
  assert.ok(presence > locale);
  assert.equal(html.includes('class="locale-control"'), true);
  assert.equal(html.includes('data-relay-locale="zh-Hant"'), true);
  assert.equal(html.includes('data-relay-locale="en"'), true);
});

test('browser geometry fixture uses the production i18n provider', () => {
  const fixture = read('test/fixtures/live-p0-layout.html');
  assert.match(fixture, /<script src="\/i18n\.js"><\/script>/);
  assert.match(fixture, /relayI18n\?\.setLocale\?\.\('zh-Hant'/);
  assert.doesNotMatch(fixture, /window\.relayI18n\s*=/,
    'geometry proof must not replace the production provider with a partial stub');
});

test('product surfaces localize while Technical details and Raw stay technical', () => {
  const html = read('public/index.html');
  assert.equal(html.includes('data-i18n="song.label"'), true);
  // The Mic section label reads Mic in both locales, so it carries no key.
  assert.equal(html.includes('<div class="section-label">Mic</div>'), true);
  assert.equal(html.includes('data-i18n="take.record"'), true);
  assert.equal(html.includes('data-i18n="system.summary"'), true);
  assert.equal(html.includes('>Technical details<'), true);
  assert.equal(html.includes('>Raw<'), true);
  assert.equal(html.includes('data-i18n="diagnostics.raw"'), false);
});

test('dynamic visible presenters rerender when locale changes', () => {
  for (const path of [
    'public/live-status.js',
    'public/mic-actions.js',
    'public/people-ui.js',
    'public/room-sound-ui.js',
    'public/recording-ui.js',
    'public/take-history.js',
    'public/song-surface.js',
    'public/youtube.js',
    'public/system-details.js',
  ]) {
    assert.equal(read(path).includes('relay-locale-changed'), true, path);
  }
  assert.equal(read('public/presence.js').includes('relay-locale-changed'), false,
    'Presence is authority, not a visible presenter');
});

test('empty Song copy keeps voice-only Mic and Take legitimate', () => {
  const i18n = read('public/i18n.js');
  assert.equal(i18n.includes("'voice.addSongToBegin': 'Take the mic, or add a song for backing.'"), true);
  assert.equal(i18n.includes("'voice.addSongToBegin': '可以直接拿 Mic，或加入歌曲作伴奏。'"), true);
});

test('locale is not room authority or a protocol command', () => {
  const i18n = read('public/i18n.js');
  assert.equal(i18n.includes('socket.send'), false);
  assert.equal(i18n.includes('relayActiveRole'), false);
  const youtube = read('public/youtube.js');
  const localeHandler = youtube.slice(youtube.indexOf("window.addEventListener('relay-locale-changed'"));
  assert.equal(localeHandler.includes('requestRoomSongCommand('), false,
    'locale rerender must not synthesize room song commands');
});

test('Live feature copy registers through the base relayI18n provider', () => {
  const baseCopy = read('public/i18n.js');
  const liveCopy = read('public/live-i18n.js');
  const micActions = read('public/mic-actions.js');
  const people = read('public/people-ui.js');
  const recording = read('public/recording-ui.js');
  const takeHistory = read('public/take-history.js');
  const roomSound = read('public/room-sound-ui.js');
  const roomSoundPresentation = read('public/room-sound-presentation.js');

  assert.match(baseCopy, /function registerMessages\(bundle\)/);
  assert.match(baseCopy, /Relay i18n key already registered:/,
    'base provider must reject conflicting key ownership');
  assert.match(baseCopy, /registerMessages,/,
    'the public provider must expose feature-message registration');
  assert.match(liveCopy, /base\?\.registerMessages\?\.\(messages\);/);
  assert.doesNotMatch(liveCopy, /base\.t\s*=|base\.has\s*=|const baseT|const baseHas|function format\(/,
    'feature message packs must not wrap or replace provider lookup behavior');

  for (const key of [
    'mic.take',
    'mic.release',
    'mic.takeover',
    'mic.takeoverPrompt',
  ]) {
    assert.equal((baseCopy.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g')) ?? []).length, 2, key);
    assert.equal((liveCopy.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g')) ?? []).length, 0,
      `${key} must not be re-owned by the Live feature pack`);
  }

  for (const key of [
    'people.inRoom',
    'recording.record',
    'recording.failed',
    'recording.blocked.reconnecting',
    'takeHistory.summary',
    'takeHistory.notice.release',
    'takeHistory.download',
    'roomSound.label',
  ]) {
    assert.equal((liveCopy.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g')) ?? []).length, 2, key);
  }

  assert.match(baseCopy, /'mic\.release': '放 Mic'/);
  assert.match(baseCopy, /'mic\.takeover': '接手 Mic'/);
  assert.match(baseCopy, /'mic\.takeoverPrompt': '接手後，\{name\} 的 Mic 會停止。'/);
  assert.match(liveCopy, /'recording\.failed': '錄音未完成'/);
  assert.match(liveCopy, /'takeHistory\.notice\.release': '拿著 Mic 時不能播放錄音。'/);
  assert.match(liveCopy, /'roomSound\.label': '房間聲音'/);

  for (const source of [micActions, people, recording, takeHistory, roomSound]) {
    assert.match(source, /relayI18n\?\.t/);
    assert.doesNotMatch(source, /function chinese|localCopy\(/);
  }
  assert.doesNotMatch(roomSoundPresentation, /isChinese|traditionalChinese|function copy\(/);
});

test('release-era voice feedback stays inside the locale boundary', () => {
  const i18n = read('public/i18n.js');
  const live = read('public/live-status.js');

  assert.match(i18n, /'voice\.startingYours':/);
  assert.match(i18n, /'voice\.interruptedYours':/);
  assert.match(i18n, /'voice\.useSpeaker': 'Keep the sound playing aloud so Relay can hear the playback correctly\.'/);
  assert.match(i18n, /'voice\.useSpeaker': '保持外放，Relay 才能正確聽到播放內容。'/);
  assert.match(i18n, /'voice\.keepSpeakerAudible': '請讓喇叭保持有聲。'/);
  assert.match(i18n, /'system\.attention\.mic-audio-stalled':/);
  assert.match(live, /t\('voice\.startingYours'\)/);
  assert.match(live, /t\('voice\.interruptedYours'\)/);
  assert.match(live, /t\('voice\.useSpeaker'\)/);
  assert.doesNotMatch(i18n, /headphones|耳機/i);
  const sourceHtml = read('public/source.html');
  assert.match(sourceHtml, /校準和唱歌時請保持外放，Relay 才能正確聽到播放內容。/);
  assert.doesNotMatch(sourceHtml, /耳機/);
  assert.doesNotMatch(read('public/recorder.js'), /take\.reviewReleaseMic|take\.reviewPausedForMic/,
    'recording lifecycle must not regain Take review copy ownership');
});

test('Take History visible wording is owned by the registered feature dictionary', () => {
  const history = read('public/take-history.js');
  const liveCopy = read('public/live-i18n.js');

  assert.match(history, /import '\.\/live-i18n\.js';/);
  assert.match(history, /window\.addEventListener\('relay-locale-changed', renderHistory\)/);
  assert.match(history, /t\('takeHistory\.notice\.release'\)/);
  assert.match(history, /t\('takeHistory\.notice\.paused'\)/);
  assert.match(history, /t\('takeHistory\.download'\)/);
  assert.match(history, /t\('takeHistory\.panelAria'\)/);
  assert.doesNotMatch(history, /localCopy\(|Recordings don’t play while you hold the mic\.|拿著 Mic 時不能播放錄音。/);
  assert.match(liveCopy, /'takeHistory\.group\.voice': 'Voice only'/);
  assert.match(liveCopy, /'takeHistory\.group\.voice': '純人聲'/);
});
