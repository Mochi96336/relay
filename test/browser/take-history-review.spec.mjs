import { mkdirSync } from 'node:fs';

import { expect, test } from '@playwright/test';

const LIVE_URL = process.env.RELAY_INTERACTION_URL ?? 'http://127.0.0.1:4173/';

mkdirSync('screenshots', { recursive: true });

function endedToday(hour, minute) {
  const value = new Date();
  value.setHours(hour, minute, 0, 0);
  return value.getTime();
}

function historyEntry(takeId, hour, minute, durationMs, overrides = {}) {
  return {
    takeId,
    endedAtMs: endedToday(hour, minute),
    songVideoId: null,
    artifact: {
      url: `/takes/${takeId}.wav`,
      durationMs,
    },
    qualityVerdict: 'clean',
    recovered: false,
    ...overrides,
  };
}

const initialHistory = () => [
  historyEntry('recording-0712', 7, 12, 38_000),
  historyEntry('recording-0705', 7, 5, 42_000),
  historyEntry('recording-0658', 6, 58, 35_000),
];

// One second of 8 kHz 8-bit silence: a real file for the player to read, so
// a missing one (404) never puts "can't be played" over the notice under test.
function silentWav(seconds = 1, rate = 8000) {
  const samples = seconds * rate;
  const wav = Buffer.alloc(44 + samples, 0x80);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + samples, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples, 40);
  return wav;
}

async function installTakeHistoryHarness(page) {
  await page.addInitScript(() => {
    localStorage.setItem('relay.locale.v1', 'zh-Hant');

    HTMLMediaElement.prototype.play = function play() {
      Object.defineProperty(this, 'paused', {
        configurable: true,
        writable: true,
        value: false,
      });
      this.dispatchEvent(new Event('play'));
      return Promise.resolve();
    };
    HTMLMediaElement.prototype.pause = function pause() {
      const wasPlaying = this.paused === false;
      Object.defineProperty(this, 'paused', {
        configurable: true,
        writable: true,
        value: true,
      });
      if (wasPlaying) this.dispatchEvent(new Event('pause'));
    };
    HTMLMediaElement.prototype.load = function load() {};

    class SilentWebSocket extends EventTarget {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;

      constructor(url) {
        super();
        this.url = String(url);
        this.readyState = SilentWebSocket.CONNECTING;
        this.bufferedAmount = 0;
        this.binaryType = 'blob';
        queueMicrotask(() => {
          if (this.readyState !== SilentWebSocket.CONNECTING) return;
          this.readyState = SilentWebSocket.OPEN;
          this.dispatchEvent(new Event('open'));
        });
      }

      send() {}

      close() {
        if (this.readyState === SilentWebSocket.CLOSED) return;
        this.readyState = SilentWebSocket.CLOSED;
        this.dispatchEvent(new CloseEvent('close'));
      }
    }

    window.WebSocket = SilentWebSocket;
    window.relayIdentityReady = Promise.resolve();
  });

  await page.route('https://www.youtube.com/**', (route) => route.abort());
  await page.route('**/takes/*.wav*', (route) => route.fulfill({
    status: 200,
    contentType: 'audio/wav',
    body: silentWav(),
  }));
  // The Relay's reading of each recording's shape: loudness rising from
  // -40 to -10 dBFS.
  await page.route('**/takes/*/shape*', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ rmsDb: Array.from({ length: 240 }, (_, i) => -40 + (30 * i) / 239) }),
  }));
  await page.goto(LIVE_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#take-history-panel', { state: 'attached' });
  await expect(page.locator('#last-take-review')).toBeHidden();
}

async function publishHistory(page, history, { lifecycle = 'idle', take = null } = {}) {
  await page.evaluate(({ nextHistory, nextLifecycle, nextTake }) => {
    window.dispatchEvent(new CustomEvent('relay-take-status', {
      detail: {
        type: 'take-status',
        lifecycle: nextLifecycle,
        take: nextTake,
        history: nextHistory,
      },
    }));
  }, {
    nextHistory: history,
    nextLifecycle: lifecycle,
    nextTake: take,
  });
}

async function openHistory(page) {
  const recent = page.locator('#last-take-toggle');
  await expect(recent).toBeVisible();
  await recent.click();
  await expect(page.locator('#take-history-panel')).toHaveAttribute('open', '');
  await expect(page.locator('#close-take-history')).toBeFocused();
}

async function renderedTakeIds(page) {
  return page.locator('.take-history-item').evaluateAll(
    (nodes) => nodes.map((node) => node.dataset.takeId),
  );
}

test('Take History is review-first without changing newest-first selection semantics', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installTakeHistoryHarness(page);

  const history = initialHistory();
  await publishHistory(page, history);
  await openHistory(page);

  const panel = page.locator('#take-history-panel');
  const review = page.locator('#last-take-review');
  const player = page.locator('#recording-player');
  const selected = page.locator('.take-history-selected');

  await expect(page.locator('.take-history-heading-copy strong')).toHaveText('錄音');
  await expect(page.locator('.take-history-heading-copy span')).toHaveText('3 段');
  await expect(page.locator('.take-history-group-copy strong')).toHaveText('純人聲');
  await expect(page.locator('#download-recording')).toHaveText('下載錄音');

  await page.evaluate(() => window.relayI18n.setLocale('en', { persist: false }));
  await expect(page.locator('.take-history-heading-copy strong')).toHaveText('Recordings');
  await expect(page.locator('.take-history-heading-copy span')).toHaveText('3 recordings');
  await expect(page.locator('.take-history-group-copy strong')).toHaveText('Voice only');
  await expect(page.locator('#close-take-history')).toHaveText('Done');
  await expect(page.locator('#download-recording')).toHaveText('Download recording');
  await expect(panel).toHaveAttribute('aria-label', 'Recording history');

  await page.evaluate(() => window.relayI18n.setLocale('zh-Hant', { persist: false }));
  await expect(page.locator('.take-history-heading-copy strong')).toHaveText('錄音');
  await expect(page.locator('.take-history-heading-copy span')).toHaveText('3 段');

  expect(await renderedTakeIds(page)).toEqual([
    'recording-0712',
    'recording-0705',
    'recording-0658',
  ]);

  const sheetOrder = await page.locator('.take-history-sheet').evaluate((sheet) => (
    [...sheet.children].map((node) => node.className)
  ));
  expect(sheetOrder).toEqual([
    'take-history-panel-heading',
    'take-history-review',
    'take-history-groups',
  ]);

  await expect(page.locator('[data-take-id="recording-0712"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(selected).toContainText('07:12');
  await expect(selected).toContainText('0:38');
  await expect(page.locator('#download-recording')).toHaveText('下載錄音');

  const visibleCopy = await panel.innerText();
  expect(visibleCopy).not.toMatch(/\bTake\b/);
  expect(visibleCopy).not.toContain('Download WAV');
  expect(visibleCopy).not.toContain('下載 WAV');

  await page.locator('[data-take-id="recording-0658"]').click();
  await expect(page.locator('[data-take-id="recording-0658"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(selected).toContainText('06:58');
  await expect(selected).toContainText('0:35');
  await expect(player).toHaveAttribute('src', /recording-0658\.wav/);
  expect(await renderedTakeIds(page)).toEqual([
    'recording-0712',
    'recording-0705',
    'recording-0658',
  ]);

  const newest = historyEntry('recording-0720', 7, 20, 41_000);
  await publishHistory(page, history, {
    lifecycle: 'ready',
    take: {
      takeId: newest.takeId,
      endedAtMs: newest.endedAtMs,
      song: null,
      artifact: newest.artifact,
      quality: { verdict: 'clean' },
    },
  });

  expect(await renderedTakeIds(page)).toEqual([
    'recording-0720',
    'recording-0712',
    'recording-0705',
    'recording-0658',
  ]);
  await expect(page.locator('[data-take-id="recording-0720"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(selected).toContainText('07:20');
  await expect(player).toHaveAttribute('src', /recording-0720\.wav/);
  await expect(page.locator('.take-history-review')).toHaveCount(1);
  await expect(page.locator('#recording-player')).toHaveCount(1);

  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('relay-microphone-local-state', {
      detail: { active: true },
    }));
    return document.querySelector('#recording-player').play();
  });
  await expect(page.locator('#recording-player')).toHaveJSProperty('paused', true);
  await expect(page.locator('.take-history-notice')).toHaveText('拿著 Mic 時不能播放錄音。');

  await page.evaluate(() => window.relayI18n.setLocale('en', { persist: false }));
  await expect(page.locator('.take-history-notice')).toHaveText('No playback while you hold the mic.');
  await page.evaluate(() => window.relayI18n.setLocale('zh-Hant', { persist: false }));
  await expect(page.locator('.take-history-notice')).toHaveText('拿著 Mic 時不能播放錄音。');

  await page.evaluate(async () => {
    window.dispatchEvent(new CustomEvent('relay-microphone-local-state', {
      detail: { active: false },
    }));
    await document.querySelector('#recording-player').play();
  });
  await expect(page.locator('#recording-player')).toHaveJSProperty('paused', false);
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('relay-microphone-local-state', {
      detail: { active: true },
    }));
  });
  await expect(page.locator('#recording-player')).toHaveJSProperty('paused', true);
  await expect(page.locator('.take-history-notice')).toHaveText('你拿起 Mic，錄音已暫停。');

  const noHorizontalScroll = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(noHorizontalScroll).toBe(true);
  await expect(page.locator('#download-recording')).toBeVisible();
  await page.screenshot({ path: 'screenshots/take-history-review-mobile.png' });

  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('relay-microphone-local-state', {
      detail: { active: false },
    }));
  });
  await page.keyboard.press('Escape');
  await expect(panel).not.toHaveAttribute('open', '');
  await expect(page.locator('#last-take-toggle')).toBeFocused();

  await openHistory(page);
  await panel.evaluate((node) => node.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  await expect(panel).not.toHaveAttribute('open', '');
  await expect(page.locator('#last-take-toggle')).toBeFocused();

  await publishHistory(page, []);
  await expect(review).toBeHidden();
  await expect(page.locator('#last-take')).toBeHidden();
});

test('a recording plays through the page transport, never the browser player', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installTakeHistoryHarness(page);
  await publishHistory(page, initialHistory());
  await openHistory(page);

  const player = page.locator('#recording-player');
  const play = page.locator('#take-play');
  const seek = page.locator('#take-seek');
  const time = page.locator('#take-time');
  const transport = page.locator('#take-transport');

  expect(await player.getAttribute('controls')).toBeNull();
  await expect(player).toBeHidden();
  await expect(play).toHaveAttribute('aria-label', '播放');
  // The file's own length once read (the harness serves one second): the
  // time played under the line's start, the time left under its end.
  await expect(transport.locator('.media-transport-elapsed')).toHaveText('0:00');
  await expect(time).toHaveText('\u22120:01');
  // The recording's shape from the Relay, one bar per 4 px of line.
  await expect(transport).toHaveAttribute('data-wave', 'on');
  const wave = await transport.evaluate((node) => ({
    bars: node.querySelector('.media-transport-wave path').getAttribute('d').match(/M/g).length,
    width: node.querySelector('.media-transport-track').clientWidth,
    same: node.querySelector('.media-transport-wave path').getAttribute('d')
      === node.querySelector('.media-transport-wave-played path').getAttribute('d'),
  }));
  expect(wave.bars).toBe(Math.floor(wave.width / 4));
  expect(wave.same).toBe(true);
  await expect(seek).toBeEnabled();
  await expect(seek).toHaveAttribute('aria-valuetext', '0:00 / 0:01');
  await expect(page.locator('#take-transport')).toHaveAttribute('aria-label', '所選錄音播放');
  expect((await play.boundingBox()).height).toBeGreaterThanOrEqual(44);
  expect((await page.locator('#take-transport').boundingBox()).height).toBeGreaterThanOrEqual(44);

  // Holding the Mic, the press is refused before play(): nothing starts.
  await page.evaluate(() => {
    window.takePlays = 0;
    document.querySelector('#recording-player').addEventListener('play', () => { window.takePlays += 1; });
    window.dispatchEvent(new CustomEvent('relay-microphone-local-state', { detail: { active: true } }));
  });
  await play.click();
  await expect(page.locator('.take-history-notice')).toHaveText('拿著 Mic 時不能播放錄音。');
  expect(await page.evaluate(() => window.takePlays)).toBe(0);
  await expect(play).toHaveAttribute('aria-label', '播放');

  // Mic down: the notice goes, the press plays, and the word becomes Pause.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('relay-microphone-local-state', { detail: { active: false } })));
  await expect(page.locator('.take-history-notice')).toHaveText('');
  await play.click();
  await expect(player).toHaveJSProperty('paused', false);
  await expect(play).toHaveAttribute('aria-label', '暫停');
  await expect(play).toHaveAttribute('data-playing', 'true');
  await page.evaluate(() => window.relayI18n.setLocale('en', { persist: false }));
  await expect(play).toHaveAttribute('aria-label', 'Pause');
  await expect(page.locator('#take-transport')).toHaveAttribute('aria-label', 'Selected recording playback');
  await page.evaluate(() => window.relayI18n.setLocale('zh-Hant', { persist: false }));
  await play.click();
  await expect(player).toHaveJSProperty('paused', true);
  await expect(play).toHaveAttribute('aria-label', '播放');

  // Without its shape (the Relay could not read it) the line stays plain.
  await page.route('**/takes/recording-0705/shape*', (route) => route.fulfill({ status: 422, body: '' }));
  await page.locator('[data-take-id="recording-0705"]').click();
  await expect(transport).toHaveAttribute('data-wave', 'off');
  await expect(transport.locator('.media-transport-wave path').first()).toHaveAttribute('d', 'M0 20H320');

  // A file that can't be read says so in the notice line.
  await page.route('**/takes/recording-0658.wav*', (route) => route.fulfill({ status: 404, body: '' }));
  await page.locator('[data-take-id="recording-0658"]').click();
  await expect(page.locator('.take-history-notice')).toHaveText('這段錄音無法播放。');
  await page.locator('[data-take-id="recording-0712"]').click();
  await expect(page.locator('.take-history-notice')).toHaveText('');
});

test('a Take whose voice and music were kept downloads them apart, in the one place to download', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await installTakeHistoryHarness(page);
  const tracks = { voice: '/takes/recording-0712/voice.wav', music: '/takes/recording-0712/music.wav' };
  const [latest, ...older] = initialHistory();
  await publishHistory(page, [{ ...latest, tracks }, ...older]);
  await openHistory(page);

  const full = page.locator('#download-recording');
  const voice = page.locator('#download-voice');
  const music = page.locator('#download-music');
  await expect(page.locator('.take-history-downloads')).toHaveText('下載完整人聲音樂');
  for (const [link, name, href, file] of [
    [full, '下載完整錄音', /\/takes\/recording-0712\.wav$/, 'relay-take-recordin.wav'],
    [voice, '下載人聲', /\/takes\/recording-0712\/voice\.wav$/, 'relay-take-recordin-voice.wav'],
    [music, '下載音樂', /\/takes\/recording-0712\/music\.wav$/, 'relay-take-recordin-music.wav'],
  ]) {
    await expect(link).toHaveAccessibleName(name);
    await expect(link).toHaveAttribute('href', href);
    await expect(link).toHaveAttribute('download', file);
    const box = await link.boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  await page.evaluate(() => window.relayI18n.setLocale('en', { persist: false }));
  await expect(page.locator('.take-history-downloads')).toHaveText('DownloadFullVoiceSong');
  // Beside the three, the longest notice still fits the row: the list under it stays put.
  const footer = page.locator('.take-history-review-footer');
  const footerHeight = (await footer.boundingBox()).height;
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('relay-microphone-local-state', { detail: { active: true } }));
    document.querySelector('#take-play').click();
  });
  await expect(page.locator('.take-history-notice')).toHaveText('No playback while you hold the mic.');
  expect((await footer.boundingBox()).height).toBe(footerHeight);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('relay-microphone-local-state', { detail: { active: false } })));
  expect(await page.evaluate(() => {
    const sheet = document.querySelector('.take-history-sheet');
    return sheet.scrollWidth <= sheet.clientWidth;
  })).toBe(true);
  await page.evaluate(() => window.relayI18n.setLocale('zh-Hant', { persist: false }));
  await page.screenshot({ path: 'screenshots/take-history-tracks-mobile.png' });

  // A Take without them has its one file.
  await page.locator('[data-take-id="recording-0705"]').click();
  await expect(full).toHaveAccessibleName('下載錄音');
  await expect(voice).toBeHidden();
  await expect(music).toBeHidden();

  // Their stems leave before the Take does.
  await page.locator('[data-take-id="recording-0712"]').click();
  await expect(voice).toBeVisible();
  await publishHistory(page, initialHistory());
  await expect(voice).toBeHidden();
  await expect(full).toHaveText('下載錄音');
});

test('Take History review-first sheet stays readable on desktop', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await installTakeHistoryHarness(page);
  await publishHistory(page, initialHistory());
  await openHistory(page);

  const sheet = page.locator('.take-history-sheet');
  const review = page.locator('.take-history-review');
  const groups = page.locator('.take-history-groups');
  const download = page.locator('#download-recording');

  const [sheetBox, reviewBox, groupsBox] = await Promise.all([
    sheet.boundingBox(),
    review.boundingBox(),
    groups.boundingBox(),
  ]);
  expect(sheetBox).not.toBeNull();
  expect(reviewBox).not.toBeNull();
  expect(groupsBox).not.toBeNull();
  expect(sheetBox.width).toBeLessThanOrEqual(720);
  expect(reviewBox.y).toBeLessThan(groupsBox.y);
  await expect(download).toBeVisible();
  expect((await download.boundingBox()).height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.screenshot({ path: 'screenshots/take-history-review-desktop.png' });
});

test('a sibling tab pauses Take review while this browser holds the second Mic', async ({ page }) => {
  await installTakeHistoryHarness(page);
  await publishHistory(page, initialHistory());
  const result = await page.evaluate(async () => {
    const player = document.querySelector('#recording-player');
    const status = secondaryId => window.dispatchEvent(new CustomEvent('relay-room-second-mic', {
      detail: { secondaryId: secondaryId ?? null },
    }));
    window.relayParticipantId = 'singer-b';
    status('other');
    await player.play();
    const listenerPlaying = !player.paused;
    status('singer-b');
    const interrupted = player.paused;
    await player.play();
    const blocked = player.paused;
    status(null);
    const stayedPaused = player.paused;
    await player.play();
    return { listenerPlaying, interrupted, blocked, stayedPaused, resumed: !player.paused };
  });
  expect(result).toEqual({ listenerPlaying: true, interrupted: true, blocked: true, stayedPaused: true, resumed: true });
});

test('a replayed ready snapshot keeps the older Take being reviewed; a new Take still takes over', async ({ page }) => {
  await installTakeHistoryHarness(page);
  const history = initialHistory();
  const latest = history[0];
  const ready = (entry) => ({
    lifecycle: 'ready',
    take: { takeId: entry.takeId, endedAtMs: entry.endedAtMs, song: null, artifact: entry.artifact, quality: { verdict: 'clean' } },
  });
  await publishHistory(page, history, ready(latest));
  await openHistory(page);
  await page.locator('[data-take-id="recording-0658"]').click();
  await page.evaluate(() => document.querySelector('#recording-player').play());
  await expect(page.locator('#recording-player')).toHaveJSProperty('paused', false);

  // The recorder reconnects and replays the same latest snapshot.
  await publishHistory(page, history, ready(latest));
  await expect(page.locator('[data-take-id="recording-0658"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#recording-player')).toHaveAttribute('src', /recording-0658\.wav/);
  await expect(page.locator('#recording-player')).toHaveJSProperty('paused', false);

  // A Take that actually finished becomes the comparison target.
  const newest = historyEntry('recording-0720', 7, 20, 41_000);
  await publishHistory(page, history, ready(newest));
  await expect(page.locator('[data-take-id="recording-0720"]')).toHaveAttribute('aria-pressed', 'true');
});

test('a replayed snapshot keeps keyboard focus on the same Take and never takes it from elsewhere', async ({ page }) => {
  await installTakeHistoryHarness(page);
  const history = initialHistory();
  const ready = {
    lifecycle: 'ready',
    take: { takeId: history[0].takeId, endedAtMs: history[0].endedAtMs, song: null, artifact: history[0].artifact, quality: { verdict: 'clean' } },
  };
  await publishHistory(page, history, ready);
  await openHistory(page);
  await page.locator('[data-take-id="recording-0705"]').click();
  await page.locator('[data-take-id="recording-0705"]').focus();

  // The recorder reconnects: the list is rebuilt from the same snapshot.
  await publishHistory(page, history, ready);
  await expect(page.locator('[data-take-id="recording-0705"]')).toBeFocused();
  await expect(page.locator('[data-take-id="recording-0705"]')).toHaveAttribute('aria-pressed', 'true');

  await page.locator('#close-take-history').focus();
  await publishHistory(page, history, ready);
  await expect(page.locator('#close-take-history')).toBeFocused();
});
