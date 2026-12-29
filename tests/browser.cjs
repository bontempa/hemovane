// Run the dashboard and history assertions with fictional responses in Chromium.
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const origin = 'http://127.0.0.1';

async function smoke() {
  const html = execFileSync(process.execPath, [require.resolve('./trends.js')]);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || process.env.CHROMIUM });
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
    await liveRegressions(browser);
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
      return route.fulfill({ json: { host: 'Demo', cpu_percent: 20, interval_seconds: 1,
        features: { history: true, insight: true }, insight: { state: 'writing' } } });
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
    console.log('Dashboard: focus holds history while Insight writes, live reports continue, and Pause/Resume controls polling.');
  } finally {
    release?.();
    await page.close();
  }
}

async function liveRegressions(browser) {
  const html = execFileSync(process.execPath, [require.resolve('./trends.js'), '--page']);
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let reports = 0, historyReads = 0, detailReads = 0;
  let startedDay, unblockDay;
  const dayStarted = new Promise(resolve => { startedDay = resolve; });
  const dayGate = new Promise(resolve => { unblockDay = resolve; });
  const fixture = {cpu_percent: 12, host: 'Fixture', interval_seconds: 1,
    features: {history: true, process_details: true, insight: true}, insight: {state: 'writing'},
    processes: [{pid: 41, name: 'Worker', cpu_percent: 3}, {pid: 42, name: 'Worker', cpu_percent: 2}]};
  const points = Array.from({length: 360}, (_, i) => ({at: 120 * (i + 1), cpu_percent: 12}));
  points.splice(175, 1); // One missed 120-second beat should create exactly one gap.
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === '/') return route.fulfill({contentType: 'text/html', body: html});
    if (url.pathname === '/api/report') { reports++; return route.fulfill({json: fixture}); }
    if (url.pathname === '/api/history') {
      if (url.search !== '?span=day') return route.fulfill({json: {step_seconds: 1, points: points.slice(-1)}});
      const read = ++historyReads;
      if (read === 1) { startedDay(reports); await dayGate; }
      const rows = read === 1 ? points : points.concat({at: points.at(-1).at + 120, cpu_percent: 43});
      return route.fulfill({json: {step_seconds: 120, points: rows}});
    }
    if (url.pathname === '/api/process/41') {
      detailReads++;
      return route.fulfill({json: {pid: 41, name: 'Worker', parent: 12}});
    }
    return route.abort();
  });
  try {
    await page.goto(origin + '/');
    await page.locator('#state', {hasText: 'Live'}).waitFor();
    await page.getByText('Writing…', {exact: true}).waitFor();
    await page.locator('#day').click();
    let startTimer;
    const start = await Promise.race([dayStarted, new Promise((_, reject) => {
      startTimer = setTimeout(() => reject(new Error('day history never requested during Insight writing')), 2500);
    })]).finally(() => clearTimeout(startTimer));
    try {
      // A held history response must not block the independent 900 ms status poll.
      await page.waitForResponse(res => res.url() === origin + '/api/report' && res.ok(), {timeout: 3000});
      assert.ok(reports > start);
    } finally { unblockDay(); }
    await page.waitForFunction(() => historyRows.length === 359 || historyRows.length === 360);
    const segments = await page.evaluate(() => plots.get('CPU').paths[1].getAttribute('d').match(/M/g).length);
    assert.equal(segments, 2, '120-second points stay joined except for the actual missing beat');
    await page.waitForFunction(() => historyRows.at(-1)?.cpu_percent === 43);
    assert.ok(historyReads >= 2);
    assert.equal(await page.locator('#state').textContent(), 'Live');
    assert.equal(await page.getByText('Writing…', {exact: true}).count(), 1);

    await page.evaluate(() => { location.hash = 'processes'; });
    await page.locator('#group').check();
    const group = page.getByRole('button', {name: /^Details: Worker/});
    await group.focus();
    await page.keyboard.press('Enter');
    const pid = page.getByRole('button', {name: 'PID 41', exact: true});
    await pid.focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'selected');
    await page.locator('#extra').getByText('Parent', {exact: true}).waitFor();
    assert.equal(detailReads, 1);
    await page.keyboard.press('Escape');
    await page.locator('#panel').waitFor({state: 'hidden'});
    assert.equal(await group.evaluate(button => button === document.activeElement), true);
    assert.deepEqual(errors, []);
    console.log('PASS: 120-second day chart and missing beat; independent Insight/history polls; PID focus and Escape');
  } finally {
    unblockDay();
    await page.close();
  }
}

smoke().catch(error => { console.error(error); process.exitCode = 1; });
