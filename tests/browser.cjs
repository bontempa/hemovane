// Run the dashboard and history assertions with fictional responses in Chromium.
const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const origin = 'http://127.0.0.1';
const serverDate = at => ({date: new Date(at * 1000).toUTCString()});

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
    await page.locator('body > p').first().filter({ hasText: 'PASS' }).waitFor();
    assert.deepEqual(errors, []);
    assert.equal(await page.locator('body > p').first().textContent(), 'PASS');
    await page.locator('#pause').click();
    await page.locator('#state', { hasText: 'Paused' }).waitFor();
    await page.locator('#pause').click();
    await page.locator('#state', { hasText: 'Live' }).waitFor();
    assert.deepEqual(errors, []);
    await page.close();
    await offlineFile(browser, html);
    await inspection(browser);
    await liveRegressions(browser);
    await chartWindow(browser, false);
    await chartWindow(browser, true);
    await alertMinute(browser, false);
    await alertMinute(browser, true);
  } finally {
    await browser.close();
  }
}

async function offlineFile(browser, html) {
  const dir = mkdtempSync(join(tmpdir(), 'vane-browser-'));
  const context = await browser.newContext({ offline: true });
  try {
    const file = join(dir, 'hemovane.html');
    writeFileSync(file, html);
    const page = await context.newPage();
    const requests = [], errors = [];
    page.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(pathToFileURL(file).href);
    await page.locator('body > p').first().filter({ hasText: 'PASS' }).waitFor();
    const graph = page.getByRole('slider', { name: /^CPU history/ }).first();
    await graph.press('Home');
    assert.match(await graph.getAttribute('aria-valuetext'), /23\.0%$/);
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
    console.log('PASS: compact standalone HTML boots and runs chart WASM from file:// in offline Chromium');
  } finally {
    await context.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function inspection(browser) {
  const html = execFileSync(process.execPath, [require.resolve('./trends.js'), '--page']);
  const page = await browser.newPage({ locale: 'en-US' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const root = 'http://fixture.test/monitor/';
  let reports = 0, histories = 0, release, announceSecond;
  const hold = new Promise(resolve => { release = resolve; });
  const secondStarted = new Promise(resolve => { announceSecond = resolve; });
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
      if (n === 2) { announceSecond(); await hold; }
      return route.fulfill({ headers: serverDate(180), json: { points: [{ at: 120, cpu_percent: n }, { at: 180, cpu_percent: 50 + n }], activity: [{ at: 120 }, { at: 180 }] } });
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
    let startTimer;
    await Promise.race([secondStarted, new Promise((_, reject) => {
      startTimer = setTimeout(() => reject(new Error('second history poll never started')), 5000);
    })]).finally(() => clearTimeout(startTimer));
    await chart.press('Home');
    const first = await chart.getAttribute('aria-valuetext');
    assert.match(first, /, 1\.0%$/);
    const pending = page.waitForResponse(root + 'api/history?span=hour');
    release();
    await pending;
    await waitForReports(4);
    assert.equal(histories, 2, 'focused chart should not fetch more history');
    assert.equal(await chart.getAttribute('aria-valuetext'), first, 'late response must not replace the reading');

    // Open and focus in one browser task: a real poll may run between
    // separately dispatched events while neither inspection target has focus.
    await page.evaluate(() => {
      document.querySelector('#activity summary').click();
      document.querySelector('#minute').focus();
    });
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
      if (url.search !== '?span=day') return route.fulfill({headers: serverDate(points.at(-1).at), json: {step_seconds: 1, points: points.slice(-1)}});
      const read = ++historyReads;
      if (read === 1) { startedDay(reports); await dayGate; }
      const rows = read === 1 ? points : points.concat({at: points.at(-1).at + 120, cpu_percent: 43});
      return route.fulfill({headers: serverDate(rows.at(-1).at), json: {step_seconds: 120, points: rows}});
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
    // The slider's inclusive maximum is row count minus one. Use the rendered
    // contract rather than reaching into the bundled app's private bindings.
    const chart = page.getByRole('slider', {name: /^CPU history/});
    await chart.and(page.locator('[aria-valuemax="358"], [aria-valuemax="359"]')).waitFor();
    const segments = await chart.locator('g path').first().evaluate(path => path.getAttribute('d').match(/M/g).length);
    assert.equal(segments, 2, '120-second points stay joined except for the actual missing beat');
    await chart.and(page.locator('[aria-valuetext$=", 43.0%"]')).waitFor();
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

async function chartWindow(browser, mobile) {
  const html = execFileSync(process.execPath, [require.resolve('./trends.js'), '--page']);
  const page = await browser.newPage({locale: 'en-US', timezoneId: 'UTC', isMobile: mobile, hasTouch: mobile,
    colorScheme: mobile ? 'light' : 'dark', viewport: {width: mobile ? 320 : 1440, height: 900}});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const end = Date.UTC(2026, 11, 30, 1) / 1000;
  let serverNow = end, historyReads = 0, sendDate = true;
  const points = [end - 72000, end - 71880, end - 71760].map(at => ({at, cpu_percent: 7}));
  for (let offset = 7200; offset >= 3600; offset -= 120) {
    if (offset !== 5400) points.push({at: end - offset, cpu_percent: offset === 4800 ? null : offset === 3600 ? 78 : 20});
  }
  await page.clock.setFixedTime(new Date((end + 3600) * 1000)); // Browser clock is an hour ahead of the server.
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === '/') return route.fulfill({contentType: 'text/html', body: html});
    if (url.pathname === '/api/report') return route.fulfill({json: {host: 'Fixture', cpu_percent: 78,
      memory: {total: 4096, available: 1024}, interval_seconds: 1, features: {history: true}}});
    if (url.pathname === '/api/history') {
      historyReads++;
      return route.fulfill({headers: sendDate ? serverDate(serverNow) : {}, json: {step_seconds: 120, points}});
    }
    return route.abort();
  });
  const control = id => page.locator('#chart' + id);
  const activate = id => mobile ? control(id).tap() : control(id).press('Enter');
  const chart = page.locator('.graph[aria-label^="CPU history"]:visible');
  const memory = page.getByRole('img', {name: /Memory history: No readings/});
  const segments = () => chart.locator('g path').first().evaluate(path => (path.getAttribute('d')?.match(/M/g) ?? []).length);
  const mode = s => control('WindowReadout').filter({hasText: s}).waitFor({timeout: 5000});
  const bounds = s => control('WindowBounds').filter({hasText: s}).waitFor({timeout: 5000});
  try {
    await page.goto(origin + '/#hardware');
    await page.locator('#day').click();
    await bounds(/Dec 29, 01:00:00.*Dec 30, 01:00:00/);
    const ticks = chart.locator('xpath=../..').locator('.ticks');
    assert.match(await ticks.textContent(), /Dec 29, 01:00:00.*Dec 30, 01:00:00/);
    assert.equal(await segments(), 4, 'full day preserves absent buckets and null values');
    const path = await chart.locator('g path').first().getAttribute('d');
    assert.match(path, /L958\.3 [\d.]+$/, 'recent stale sample must leave room before the right edge');
    assert.equal(await memory.getAttribute('tabindex'), '-1');
    assert.equal(await memory.getAttribute('aria-valuenow'), null);
    if (!mobile) {
      await chart.press('End');
      assert.match(await chart.getAttribute('aria-valuetext'), /Dec 30, 00:00:00, 78\.0%/);
      await page.locator('#heading').focus();
    }

    serverNow += 120;
    await bounds(/Dec 30, 01:02:00/); // Same rows, later HTTP Date.
    await page.locator('#pause').click();
    await mode('Paused at last history update');
    const stopped = historyReads;
    serverNow += 120;
    await activate('ZoomIn');
    await mode(/Inspecting.*Dec 29, 13:02:00.*Dec 30, 01:02:00/);
    assert.equal(await segments(), 3);
    assert.equal(await control('Later').getAttribute('aria-disabled'), 'true');
    await activate('Earlier');
    await mode(/Dec 29, 07:02:00.*Dec 29, 19:02:00/);
    assert.equal(await segments(), 0);
    assert.equal(await chart.getAttribute('role'), 'img');
    assert.equal(await chart.getAttribute('tabindex'), '-1');
    assert.match(await chart.getAttribute('aria-label'), /No readings in this window/);
    if (mobile) await chart.tap(); else await chart.click();
    assert.equal(await chart.locator('.cursor').isVisible(), false);
    assert.equal(await chart.locator('.brush').isVisible(), false);
    await activate('Later');
    assert.equal(await segments(), 3);
    await activate('ZoomOut');
    await mode('Paused at last history update');
    assert.equal(historyReads, stopped, 'local inspection does not resume paused reads');
    await page.locator('#pause').click();
    await bounds(/Dec 30, 01:04:00/);

    // Use the actual visible controls on touch, and a backwards pointer brush on desktop.
    if (mobile) await activate('ZoomIn');
    else {
      await chart.scrollIntoViewIfNeeded();
      const {x,y,width,height} = await chart.boundingBox();
      await page.mouse.move(x + width * .965, y + height / 2);
      await page.mouse.down();
      await page.mouse.move(x + width * .90, y + height / 2, {steps: 5});
      assert.equal(await chart.locator('.brush').isVisible(), true);
      await page.mouse.up();
      await chart.press('Home');
      assert.match(await chart.getAttribute('aria-valuetext'), /Dec 29, 23:00:00, 20\.0%/);
    }
    await mode('Inspecting');
    assert.equal(await segments(), 3);
    assert.equal(await chart.locator('.brush').isVisible(), false);
    const frozen = await control('WindowReadout').textContent();
    sendDate = false;
    const reads = historyReads;
    await page.waitForResponse(res => res.url() === origin + '/api/report' && res.ok());
    assert.equal(historyReads, reads, 'adjusted window holds even when live reports poll');
    assert.equal(await control('WindowReadout').textContent(), frozen);
    await activate('Reset');
    await mode('Following latest');
    await bounds(/Dec 30, 02:00:00/); // No Date header: use browser receipt time, not the stale sample.
    assert.equal(await segments(), 4);
    assert.equal(await control('Reset').getAttribute('aria-disabled'), 'true');
    if (!mobile) assert.equal(await control('Reset').evaluate(el => el === document.activeElement && el.matches(':focus-visible')), true);

    for (const width of mobile ? [320, 390] : [559, 560, 561, 800, 801, 1000, 1440]) {
      await page.setViewportSize({width,height:900});
      await page.waitForFunction(() => innerWidth === document.documentElement.clientWidth && document.documentElement.scrollWidth <= innerWidth);
      const geometry = await page.locator('#chartWindow').evaluate(bar => {
        const box = bar.getBoundingClientRect(), buttons = [...bar.querySelectorAll('button')].map(el => el.getBoundingClientRect());
        const summary = bar.querySelector('.chart-summary').getBoundingClientRect();
        return {fits: buttons.every((b, i) => b.left >= box.left && b.right <= box.right && b.width > 0 &&
          (!i || buttons[i-1].right <= b.left) && (summary.right <= b.left || summary.bottom <= b.top)), height: buttons[0].height};
      });
      assert.ok(geometry.fits, `toolbar overlaps at ${width}px`);
      if (mobile) assert.ok(geometry.height >= 44, `touch target at ${width}px`);
    }
    assert.deepEqual(errors, []);
    console.log(`PASS: ${mobile ? 'light 320px touch' : 'dark desktop keyboard/brush'} chart zoom, pan, reset, clock, empty plots and gaps`);
  } finally {
    await page.close();
  }
}

async function alertMinute(browser, mobile) {
  const html = execFileSync(process.execPath, [require.resolve('./trends.js'), '--page']);
  const page = await browser.newPage({locale:'en-US', timezoneId:'UTC', isMobile:mobile, hasTouch:mobile,
    viewport:{width:mobile ? 320 : 1440, height:900}});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const now = Date.UTC(2026, 11, 30, 1) / 1000, at = now - 7200;
  let serverNow = now;
  const alerts = [
    {subject:'Exact CPU', level:'critical', began:at + 33},
    {subject:'Missing chart', level:'warning', began:at - 32, ended:at + 100},
    {subject:'Missing peaks', level:'warning', began:at + 61, ended:at + 101},
    {subject:'Expired alert', level:'warning', began:now - 86401, ended:now - 310},
  ];
  const points = [{at:at-120,cpu_percent:12},{at,cpu_percent:41},{at:at+60,cpu_percent:90}];
  const peak = (minute, name) => ({at:minute, cpu:{at:minute+17,name,pid:7,percent:81}});
  const activity = [peak(at-120,'wrong-adjacent'), {...peak(at,'right-process'),
    write:{at:at+21, name:'right-writer', pid:8, bytes_per_second:1888}}];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === '/') return route.fulfill({contentType:'text/html', body:html});
    if (url.pathname === '/api/report') return route.fulfill({json:{cpu_percent:95, alerts, features:{history:true}, interval_seconds:1}});
    if (url.pathname === '/api/history') return route.fulfill({headers:serverDate(serverNow),
      json: url.searchParams.get('span') === 'day' ? {points,activity,step_seconds:60} : {points:[{at:now,cpu_percent:95}]}});
    return route.abort();
  });
  const chart = page.locator('.graph[aria-label^="CPU history"]:visible');
  const status = page.locator('#alertMinuteStatus');
  const inspect = async subject => {
    const link = page.locator('.hc-note').filter({hasText:subject}).getByRole('link',{name:'Inspect alert minute'});
    if (mobile) {
      await link.waitFor({timeout:5000});
      assert.ok((await link.boundingBox()).height >= 44);
      await link.tap({timeout:5000});
    } else await link.press('Enter',{timeout:5000});
  };
  const openAlerts = () => page.goto(origin + '/#alerts');
  try {
    await openAlerts();
    await inspect('Exact CPU');
    await status.filter({hasText:'Dec 29, 23:00:00'}).waitFor({timeout:5000});
    await page.locator('#cpuPeak').filter({hasText:'right-process'}).waitFor();
    assert.match(await page.locator('#writePeak').textContent(), /right-writer/);
    assert.equal(new URL(page.url()).hash, '#overview?minute=' + at);
    assert.equal(await chart.first().getAttribute('aria-valuemax'), '0');
    assert.match(await chart.first().getAttribute('aria-valuetext'), /Dec 29, 23:00:00, 41\.0%/);
    assert.ok(await chart.first().locator('.cursor').isVisible());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.reload();
    await page.locator('#cpuPeak').filter({hasText:'right-process'}).waitFor();
    await page.getByRole('link',{name:'Back to live charts'}).click();
    await status.waitFor({state:'hidden'});
    await page.locator('.graph[aria-valuetext$="95.0%"]:visible').first().waitFor();

    for (const [subject, message] of [['Missing chart', 'No chart reading was retained'],
      ['Expired alert', 'Alert minute expired'], ['Missing peaks', 'No process peaks were retained']]) {
      await openAlerts();
      await inspect(subject);
      await status.filter({hasText:message}).waitFor({timeout:5000});
      assert.equal(await page.locator('#activity').isVisible(), false);
      if (subject !== 'Missing peaks') {
        assert.equal(await chart.first().getAttribute('aria-valuetext'), null);
        assert.equal(await chart.first().locator('.cursor').isVisible(), false);
      } else assert.match(await chart.first().getAttribute('aria-valuetext'), /90\.0%/);
    }
    await openAlerts();
    await inspect('Exact CPU');
    await page.locator('#cpuPeak').filter({hasText:'right-process'}).waitFor();
    serverNow = at + 86400;
    await status.filter({hasText:'Alert minute expired'}).waitFor({timeout:5000});
    assert.equal(await page.locator('#activity').isVisible(), false);
    assert.equal(await chart.first().getAttribute('aria-valuetext'), null);
    assert.equal(await chart.first().locator('.cursor').isVisible(), false);
    assert.deepEqual(errors, []);
    console.log(`PASS: ${mobile ? '320px touch' : 'desktop keyboard'} exact alert chart and peaks, missing data and expiry`);
  } finally { await page.close(); }
}

smoke().catch(error => { console.error(error); process.exitCode = 1; });
