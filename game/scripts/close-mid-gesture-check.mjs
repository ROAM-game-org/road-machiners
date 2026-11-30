import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchChromium } from './gpu.mjs';
import { playUrl } from './game-url.mjs';

const url = process.argv[2] ?? 'http://localhost:5173';
const { browser } = await launchChromium(chromium);

const playerItems = (page) => page.evaluate(() => {
  const w = window.__ROAM__.state;
  return JSON.stringify(w.vehicles.find((v) => v.id === w.player.vehicleId).items);
});

async function holdPartWithMouse(page) {
  await page.keyboard.press('i');
  const box = await page.locator('.inventory-screen .inv-item[data-item-id]:not(.fixed):not(.mounted)').first().boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2 + 30, { steps: 4 });
  assert(await page.locator('.inv-ghost').count(), 'A pressed part must show its ghost');
}

async function checkCloseMidDrag(page) {
  for (const close of ['Escape', 'i']) {
    await holdPartWithMouse(page);
    const before = await playerItems(page);
    await page.keyboard.press(close);
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.inv-ghost').count(), 0, `${close} mid-drag must remove the ghost before the release`);
    await page.mouse.up();
    assert.equal(await playerItems(page), before, `Releasing after ${close} mid-drag must not move, store or dump the part`);
    assert.equal(await page.locator('.modal:visible').count(), 0, 'The inventory must stay closed');
  }
}

async function checkReopenedDragStillDrops(page) {
  await holdPartWithMouse(page);
  await page.mouse.up();
  assert.equal(await page.locator('.inv-ghost').count(), 0, 'A release in an open inventory must end the drag');
  await page.keyboard.press('Escape');
}

async function checkCloseMidPan(page) {
  await page.keyboard.press('m');
  const canvas = page.locator('.map-tab canvas').first();
  const box = await canvas.boundingBox();
  const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.down();
  await page.mouse.move(centre.x + 40, centre.y, { steps: 4 });
  assert(await page.locator('.map-tab .dragging, .map-tab.dragging').count(), 'A map pan must mark the map as dragging');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.keyboard.press('m');
  assert.equal(await page.locator('.map-tab .dragging, .map-tab.dragging').count(), 0, 'A map pan cut off by a close must not stay marked as dragging');
  await page.keyboard.press('Escape');
}

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(playUrl(url));
  await page.waitForFunction(() => window.__ROAM__?.state && document.querySelector('#ui .radio-plate')?.checkVisibility());
  await page.evaluate(() => document.head.append(Object.assign(document.createElement('style'), { textContent: '#ui .tip { display: none !important }' })));
  await checkCloseMidDrag(page);
  await checkReopenedDragStillDrops(page);
  await checkCloseMidPan(page);
  assert.deepEqual(errors, [], 'No page error');
  console.log('close-mid-gesture check passed');
} finally {
  await browser.close();
}
