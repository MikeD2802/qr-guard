// From clicking a cover to continuing, as a user would.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { after, afterEach, before, test } from 'node:test';
import { black, covered, panel, redAt, startSite, staysCovered, uncovered, until } from './helpers.js';

const EVIL = '<img src=x onerror=alert(1)>\u202egnp.exe';
const inDialog = (attributes, script) => `<div id=m role=dialog ${attributes}><a href=/clicked><img src=/link.png></a></div><script>${script}</script>`;
const pages = {
  '/link': '<img src=/link.png>',
  '/waiting': '<img src=/slow.png>',
  '/long': '<img src=/long.png width=400>',
  '/two': '<body style="margin:0"><img src=/link.png style="display:block;margin-bottom:60px"><img src=/other.png>',
  '/evil': '<img src=/evil.png>',
  '/frame': '<iframe src=/link width=400 height=300></iframe>',
  '/missing': '<img src=/other.png>',
  '/final': '<h1>Final</h1>',
  '/clicked': 'The page received the click',
  '/modal': `<dialog id=d>Scan to pay<br><a href=/clicked><img src=/link.png></a></dialog><script>d.showModal()</script>`,
  '/closes-outside': inDialog('', `document.addEventListener('pointerdown',e=>{if(!m.contains(e.target))m.remove()},true)`),
  '/traps-focus': inDialog('', `window.addEventListener('click',e=>{if(!m.contains(e.target)){e.preventDefault();e.stopImmediatePropagation()}},true)`),
  '/swap': `<canvas id=c width=240 height=240></canvas><script>window.draw=(s)=>{const i=new Image();i.onload=()=>c.getContext('2d').drawImage(i,0,0);i.src=s};draw('/link.png')</script>`,
};

let site, link;
before(async () => {
  site = await startSite(pages, { link: 'http://short.test/abc', evil: EVIL, other: 'http://short.test/abd', slow: 'http://short.test/slow', long: `http://user:pass@short.test/${'long-path/'.repeat(60)}` }, {
    // Port 80 traffic for .test names comes to this site.
    args: ['--host-resolver-rules=MAP *.test 127.0.0.1:PORT', '--ip-address-space-overrides=127.0.0.1:PORT=public'],
    answer: (req, res) => {
      if (!['/abc', '/slow'].includes(req.url)) return false;
      setTimeout(() => res.writeHead(302, { location: 'http://final.test/final' }).end(), req.url === '/slow' ? 1200 : 0);
      return true;
    },
  });
  link = 'http://short.test/abc';
});
after(() => site?.close());
afterEach(() => site.closePages());

async function clickCover(page) {
  await covered(page);
  await page.waitForTimeout(700);
  const spot = await redAt(page);
  await page.mouse.click(spot.x, spot.y);
  const details = await panel(page);
  await details.ready();
  return details;
}

test('shows the address and its redirect, and continues to the address shown', async () => {
  const page = await site.open('/link');
  const details = await clickCover(page);
  assert.equal(await details.text('#content'), link);
  assert.equal(await details.text('#status'), 'It redirects you to');
  assert.equal(await details.text('#destination'), 'final.test');
  assert.equal(await details.text('#hops'), 'http://final.test/final');
  assert.match(await details.text('#cautions'), /not encrypted/);
  assert.equal(await details.text('#go'), 'Continue to final.test');
  if (process.env.SHOTS) await writeFile(`${process.env.SHOTS}/panel.png`, await details.screenshot());
  assert.deepEqual(details.errors, []);
  const opened = site.context.waitForEvent('page');
  await details.click('#go');
  const target = await opened;
  await until(async () => target.url() === 'http://final.test/final', 'did not open the final address');
});

test('opens a small panel at once, not a window or tab', async () => {
  const page = await site.open('/waiting');
  await covered(page);
  await page.waitForTimeout(700);
  const count = () => site.worker.evaluate(async () => [(await chrome.windows.getAll()).length, (await chrome.tabs.query({})).length]);
  const before = await count();
  const spot = await redAt(page);
  const start = Date.now();
  await page.mouse.click(spot.x, spot.y);
  const details = await panel(page);
  const took = Date.now() - start;
  assert.ok(took < 1000, `took ${took} ms to open`);
  // The site has not answered yet, so the user must not be able to continue.
  await until(async () => /Checking/.test(await details.text('#status')), 'no sign of progress');
  assert.equal(await details.evaluate(`document.querySelector('#go').disabled`), true);
  await details.ready();
  assert.deepEqual(await count(), before);
  const size = await details.evaluate('[innerWidth, innerHeight, document.documentElement.scrollHeight]');
  assert.ok(size[0] <= 400 && size[1] <= 600 && size[2] <= size[1], `the panel is ${size}`);
});

test('the panel works by keyboard alone', async () => {
  const page = await site.open('/link');
  const details = await clickCover(page);
  const focused = () => details.evaluate('document.activeElement.id');
  const reached = [await focused()];
  for (let i = 0; i < 2; i++) {
    await details.press('Tab');
    reached.push(await focused());
  }
  assert.deepEqual(reached, ['close', 'go', 'show']);
  await details.press('Enter');
  await uncovered(page, 'the code was not shown');
});

test('warns once about each problem, and says first why a check stopped', async () => {
  const redirected = await clickCover(await site.open('/link'));
  assert.equal(await redirected.text('#cautions'), 'The connection is not encrypted (http).');
  const stopped = await clickCover(await site.open('/missing'));
  assert.match(await stopped.text('#cautions li'), /^The check stopped because the site answered with an error/);
});

test('the buttons stay in view when an address is very long', async () => {
  const details = await clickCover(await site.open('/long'));
  if (process.env.SHOTS) await writeFile(`${process.env.SHOTS}/panel-long.png`, await details.screenshot());
  const [bottom, height, width, scrollWidth] = await details.evaluate(`[document.querySelector('footer').getBoundingClientRect().bottom, innerHeight, innerWidth, document.documentElement.scrollWidth]`);
  assert.ok(bottom <= height && height <= 600, `buttons end at ${bottom} of ${height}`);
  assert.ok(scrollWidth <= width, 'the panel scrolls sideways');
  assert.equal(width, 360, 'the panel changed width');
  await details.evaluate('scrollTo(0, 9999)');
  assert.ok(await details.evaluate('scrollY') > 0, 'the rest cannot be reached');
  assert.equal(await details.text('#content strong'), 'short.test');
});

test('the toolbar icon says that QR Guard is on', async () => {
  const page = await site.open('/final');
  await page.waitForTimeout(500);
  await site.worker.evaluate(() => chrome.action.openPopup());
  const home = await panel(page);
  await home.ready();
  assert.equal(await home.text('#title'), 'QR Guard is on');
  if (process.env.SHOTS) await writeFile(`${process.env.SHOTS}/panel-home.png`, await home.screenshot());
});

test('a second cover can be clicked while the panel is open', async () => {
  const page = await site.open('/two');
  await until(async () => (await redAt(page))?.n > 60000, 'both codes were not covered');
  await page.waitForTimeout(700);
  await page.mouse.click(120, 120);
  await (await panel(page)).ready();
  await page.mouse.click(120, 420);
  await page.waitForTimeout(600);
  const second = await panel(page);
  await second.ready();
  assert.equal(await second.text('#content'), 'http://short.test/abd');
  assert.equal(await site.worker.evaluate(async () => (await chrome.windows.getAll()).length), 1);
});

test('leaves fullscreen to open the panel, instead of filling the screen', async () => {
  const page = await site.open('/link');
  await covered(page);
  // The browser refuses to open the panel while its toolbar is hidden.
  await site.worker.evaluate(async () => {
    const { id } = await chrome.windows.getLastFocused();
    await chrome.windows.update(id, { state: 'fullscreen' });
    self.realOpen = chrome.action.openPopup;
    chrome.action.openPopup = async (options) => {
      if ((await chrome.windows.get(id)).state === 'fullscreen') throw new Error('no toolbar');
      return self.realOpen(options);
    };
  });
  try {
    const details = await clickCover(page);
    assert.equal(await details.text('#destination'), 'final.test');
    const windows = await site.worker.evaluate(async () => (await chrome.windows.getAll()).map((w) => w.state === 'fullscreen'));
    assert.deepEqual(windows, [false]);
  } finally {
    await site.worker.evaluate(() => { chrome.action.openPopup = self.realOpen; });
  }
});

test('uses a small window when the browser cannot open the panel', async () => {
  const page = await site.open('/link');
  await covered(page);
  await page.waitForTimeout(700);
  await site.worker.evaluate(() => { self.realOpen = chrome.action.openPopup; chrome.action.openPopup = () => Promise.reject(new Error('no toolbar')); });
  try {
    const spot = await redAt(page);
    const opened = site.context.waitForEvent('page', { timeout: 5000 });
    await page.mouse.click(spot.x, spot.y);
    const details = await opened;
    await until(async () => /redirects/.test(await details.textContent('#status')), 'the check did not finish');
    assert.equal(await details.textContent('#destination'), 'final.test');
    await details.close();
  } finally {
    await site.worker.evaluate(() => { chrome.action.openPopup = self.realOpen; });
  }
});

test('hostile text is shown as text, with no Continue button', async () => {
  const details = await clickCover(await site.open('/evil'));
  const shown = await details.text('#content');
  assert.ok(shown.startsWith('<img src=x onerror=alert(1)>'));
  assert.ok(shown.includes('[U+202E]'));
  assert.equal(await details.evaluate(`document.querySelectorAll('main img').length`), 0);
  assert.equal(await details.shown('#go'), false);
});

for (const path of ['/link', '/frame']) {
  test(`the user can show the code, and it stays shown: ${path}`, async () => {
    const page = await site.open(path);
    const details = await clickCover(page);
    await details.click('#show');
    await uncovered(page, 'the code was not shown');
    await page.waitForTimeout(3000);
    assert.equal(await redAt(page), null, 'it was covered again');
    assert.ok(await black(page) > 3000);
    // Only until the page is refreshed, even though it then looks the same.
    await page.reload();
    await covered(page, 'the code was not covered after a refresh');
    await staysCovered(page, 5);
  });
}

for (const path of ['/modal', '/closes-outside', '/traps-focus']) {
  test(`a click on the cover opens the details and never reaches the page: ${path}`, async () => {
    const page = await site.open(path);
    const details = await clickCover(page);
    assert.equal(await details.text('#content'), link);
    assert.ok(page.url().endsWith(path), 'the page received the click');
    await page.bringToFront();
    await covered(page, 'the dialog closed');
  });
}

test('the keyboard opens the details too', async () => {
  const page = await site.open('/link');
  await covered(page);
  await page.waitForTimeout(700);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  const details = await panel(page);
  await details.ready();
  assert.equal(await details.text('#content'), link);
});

test('the details describe the code that is there now', async () => {
  const page = await site.open('/swap');
  await covered(page);
  await page.waitForTimeout(1000);
  await page.evaluate(() => window.draw('/other.png'));
  await page.waitForTimeout(100); // Too soon for a routine look at the page.
  const details = await clickCover(page);
  assert.equal(await details.text('#content'), 'http://short.test/abd'); // One letter apart.
  assert.match(await details.text('#status'), /could not finish/);
  assert.match(await details.text('#cautions'), /error \(404\)/);
  await page.bringToFront();
  await staysCovered(page, 6);
});
