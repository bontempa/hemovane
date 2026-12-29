// Run the dashboard and history assertions with fictional responses in Chromium.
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
    await page.close();
    await inspection(browser);
  } finally {
    await browser.close();
  }
}

async function inspection(browser) {
  const html = execFileSync(process.execPath, [require.resolve('./trends.js'), '--page']);
  const page = await browser.newPage({ locale: 'en-US' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const root = 'http://fixture.test/monitor/';
  let reports = 0, histories = 0, hold, release;
  await page.route('**/*', async route => {
    const request = route.request(), url = request.url();
    if (request.method() !== 'GET') return route.abort();
    if (url === root) return route.fulfill({ contentType: 'text/html', body: html });
    if (url === root + 'api/report') {
      reports++;
      return route.fulfill({ json: { host: 'Demo', cpu_percent: 20, interval_seconds: 1, features: { history: true } } });
    }
    if (url === root + 'api/history?span=hour') {
      const n = ++histories;
      await hold;
      return route.fulfill({ json: { points: [{ at: 120, cpu_percent: n }, { at: 180, cpu_percent: 50 + n }], activity: [{ at: 120 }, { at: 180 }] } });
    }
    return route.abort();
  });
  const waitForReports = async n => {
    const until = Date.now() + 5000;
    while (reports < n && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 25));
    assert.ok(reports >= n, `expected ${n} report requests, saw ${reports}`);
  };
  try {
    await page.goto(root);
    const chart = page.getByRole('slider', { name: /^CPU history/ }).first();
    await page.locator('.graph[aria-valuetext$="51.0%"]:visible').first().waitFor();

    // Freeze with a history response already in flight, then cross two poll ticks.
    hold = new Promise(resolve => { release = resolve; });
    await page.waitForRequest(root + 'api/history?span=hour');
    await chart.press('Home');
    const first = await chart.getAttribute('aria-valuetext');
    assert.match(first, /, 1\.0%$/);
    const pending = page.waitForResponse(root + 'api/history?span=hour');
    release();
    await pending;
    await waitForReports(4);
    assert.equal(histories, 2, 'focused chart should not fetch more history');
    assert.equal(await chart.getAttribute('aria-valuetext'), first, 'late response must not replace the reading');

    await page.getByText('Minute peaks', { exact: false }).click();
    await page.getByRole('slider', { name: 'Inspect minute peaks' }).press('Home');
    await waitForReports(reports + 2);
    assert.equal(histories, 2, 'minute slider should not fetch more history');

    await page.getByRole('heading', { name: 'Overview', exact: true }).focus();
    await page.locator('.graph[aria-valuetext$="53.0%"]:visible').first().waitFor();

    await page.getByRole('button', { name: 'Pause', exact: true }).press('Enter');
    await page.locator('#state', { hasText: 'Paused' }).waitFor();
    const paused = [reports, histories];
    await new Promise(resolve => setTimeout(resolve, 1200));
    assert.deepEqual([reports, histories], paused, 'manual pause stops both polls');
    const newReport = page.waitForResponse(root + 'api/report');
    await page.getByRole('button', { name: 'Resume', exact: true }).press('Enter');
    await newReport;
    await page.locator('#state', { hasText: 'Live' }).waitFor();
    assert.deepEqual(errors, []);
    console.log('Dashboard: focus holds history, live reports continue, and Pause/Resume controls polling.');
  } finally {
    release?.();
    await page.close();
  }
}

smoke().catch(error => { console.error(error); process.exitCode = 1; });
