import { expect, test } from '@playwright/test';

const LIVE_URL = process.env.RELAY_INTERACTION_URL ?? 'http://127.0.0.1:4173/';

function historyEntry(index) {
  const endedAt = new Date();
  endedAt.setHours(8, 59 - index, 0, 0);
  const takeId = `recording-${String(index).padStart(2, '0')}`;
  return {
    takeId,
    endedAtMs: endedAt.getTime(),
    songVideoId: null,
    artifact: {
      url: `/takes/${takeId}.wav`,
      durationMs: 30_000 + index * 1_000,
    },
    qualityVerdict: 'clean',
    recovered: false,
  };
}

async function installHarness(page) {
  await page.addInitScript(() => {
    localStorage.setItem('relay.locale.v1', 'zh-Hant');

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
  await page.goto(LIVE_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#take-history-panel', { state: 'attached' });
}

async function publishLongHistory(page) {
  const history = Array.from({ length: 18 }, (_, index) => historyEntry(index));
  await page.evaluate((nextHistory) => {
    window.dispatchEvent(new CustomEvent('relay-take-status', {
      detail: {
        type: 'take-status',
        lifecycle: 'idle',
        take: null,
        history: nextHistory,
      },
    }));
  }, history);
  await page.locator('#last-take-toggle').click();
}

async function scrollReviewOutOfView(page) {
  await page.locator('.take-history-sheet').evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });

  const reviewWasAboveViewport = await page.evaluate(() => {
    const reviewRect = document.querySelector('.take-history-review').getBoundingClientRect();
    const headingRect = document.querySelector('.take-history-panel-heading').getBoundingClientRect();
    return reviewRect.bottom <= headingRect.bottom;
  });
  expect(reviewWasAboveViewport).toBe(true);
}

async function expectReviewVisibleInSheet(page) {
  const reviewVisible = await page.evaluate(() => {
    const sheetRect = document.querySelector('.take-history-sheet').getBoundingClientRect();
    const headingRect = document.querySelector('.take-history-panel-heading').getBoundingClientRect();
    const reviewRect = document.querySelector('.take-history-review').getBoundingClientRect();
    return reviewRect.top >= headingRect.bottom - 1
      && reviewRect.bottom <= sheetRect.bottom + 1;
  });
  expect(reviewVisible).toBe(true);
}

test('pointer selection of a deep recording returns review controls without stealing focus', async ({ page }) => {
  // A phone on its side: too short to hold the review, so the sheet scrolls whole.
  await page.setViewportSize({ width: 844, height: 390 });
  await installHarness(page);
  await publishLongHistory(page);

  const panel = page.locator('#take-history-panel');
  const review = page.locator('.take-history-review');
  const heading = page.locator('.take-history-panel-heading');
  const target = page.locator('[data-take-id="recording-17"]');

  await expect(panel).toHaveAttribute('open', '');
  await scrollReviewOutOfView(page);

  await target.click();
  await expect(target).toHaveAttribute('aria-pressed', 'true');
  await expect(target).toBeFocused();
  await expect(page.locator('#recording-player')).toHaveAttribute('src', /recording-17\.wav/);
  await expectReviewVisibleInSheet(page);

  await expect(review).toBeVisible();
  await expect(heading).toBeVisible();
});

test('keyboard selection of a deep recording moves focus with the revealed review', async ({ page }) => {
  // A phone on its side: too short to hold the review, so the sheet scrolls whole.
  await page.setViewportSize({ width: 844, height: 390 });
  await installHarness(page);
  await publishLongHistory(page);

  const target = page.locator('[data-take-id="recording-17"]');
  const player = page.locator('#recording-player');
  const play = page.locator('#take-play');

  await target.focus();
  await scrollReviewOutOfView(page);
  await target.press('Enter');

  await expect(target).toHaveAttribute('aria-pressed', 'true');
  await expect(player).toHaveAttribute('src', /recording-17\.wav/);
  await expect(play).toBeFocused();
  await expectReviewVisibleInSheet(page);

  const activeControlVisible = await page.evaluate(() => {
    const active = document.activeElement;
    const sheetRect = document.querySelector('.take-history-sheet').getBoundingClientRect();
    const headingRect = document.querySelector('.take-history-panel-heading').getBoundingClientRect();
    const activeRect = active?.getBoundingClientRect();
    return active?.id === 'take-play'
      && activeRect
      && activeRect.top >= headingRect.bottom - 1
      && activeRect.bottom <= sheetRect.bottom + 1;
  });
  expect(activeControlVisible).toBe(true);
});

for (const viewport of [{ width: 390, height: 844 }, { width: 360, height: 667 }, { width: 1280, height: 800 }]) {
  test(`only the list scrolls under the selected recording at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installHarness(page);
    await publishLongHistory(page);

    const list = page.locator('.take-history-groups');
    const review = page.locator('.take-history-review');
    const geometry = () => page.evaluate(() => {
      const top = (selector) => document.querySelector(selector).getBoundingClientRect().top;
      const groups = document.querySelector('.take-history-groups');
      return {
        heading: top('.take-history-panel-heading'),
        review: top('.take-history-review'),
        list: top('.take-history-groups'),
        scroll: groups.scrollTop,
      };
    });

    const opened = await geometry();
    await expect(list).toHaveAttribute('data-more-above', 'false');
    await expect(list).toHaveAttribute('data-more-below', 'true');

    await list.evaluate((node) => { node.scrollTop = 120; });
    await expect(list).toHaveAttribute('data-more-above', 'true');
    expect(await geometry()).toEqual({ ...opened, scroll: 120 });

    // Choosing a recording in view keeps the place in the list.
    await list.evaluate((node) => { node.scrollTop = node.scrollHeight; });
    await expect(list).toHaveAttribute('data-more-below', 'false');
    const end = await geometry();
    await page.locator('[data-take-id="recording-17"]').click();
    await expect(page.locator('#recording-player')).toHaveAttribute('src', /recording-17\.wav/);
    expect(await geometry()).toEqual(end);
    expect(end).toEqual({ ...opened, scroll: end.scroll });
    await expect(review).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}
