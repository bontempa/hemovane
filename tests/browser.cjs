// Run the existing synthetic dashboard and history assertions in Chromium.
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const assert = require('node:assert/strict');

async function smoke() {
  const html = execFileSync(process.execPath, [require.resolve('./trends.js')]);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => route.request().url() === 'http://fixture.test/'
      ? route.fulfill({ contentType: 'text/html', body: html }) : route.abort());
    await page.goto('http://fixture.test/');
    assert.deepEqual(errors, []);
    assert.equal(await page.locator('body > p').first().textContent(), 'PASS');
    await page.locator('#pause').click();
    await page.locator('#state', { hasText: 'Paused' }).waitFor();
    await page.locator('#pause').click();
    await page.locator('#state', { hasText: 'Live' }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

smoke().catch(error => { console.error(error); process.exitCode = 1; });
