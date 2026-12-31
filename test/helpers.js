import assert from 'node:assert/strict';
import http from 'node:http';
import { chromium } from 'playwright';
import QRCode from 'qrcode';

const extension = process.env.EXTENSION ?? new URL('../extension', import.meta.url).pathname;

export const qrPng = (text) => QRCode.toBuffer(text, { width: 240, margin: 2 });
export const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

export async function launch({ withExtension = true, args = [] } = {}) {
  const context = await chromium.launchPersistentContext('', {
    // BROWSER=<path> runs the tests in another version.
    ...(process.env.BROWSER ? { executablePath: process.env.BROWSER, headless: false } : { channel: 'chromium' }),
    viewport: { width: 900, height: 700 },
    args: [...(process.env.BROWSER ? ['--headless=new', '--no-sandbox'] : []), '--proxy-server=direct://', ...args, ...(withExtension ? [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] : [])],
  });
  const worker = withExtension ? context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker') : null;
  return { context, worker };
}

export async function until(check, message, ms = 9000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    if (await check().catch((e) => { last = e; })) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.fail(`${message} ${last ?? ''}`);
}
// The covers are in a closed shadow root, so the tests look at the screen: a
// cover is dark red, and the test pages use black only for codes.
async function look(page) {
  const shot = (await page.screenshot()).toString('base64');
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const { width, height } = image;
    const context = new OffscreenCanvas(width, height).getContext('2d');
    context.drawImage(image, 0, 0);
    const d = context.getImageData(0, 0, width, height).data;
    let [n, sumX, sumY, top, dark] = [0, 0, 0, Infinity, 0];
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] + d[i + 1] + d[i + 2] === 0) dark++;
      if (Math.abs(d[i] - 122) > 5 || Math.abs(d[i + 1] - 26) > 6 || Math.abs(d[i + 2] - 21) > 6) continue;
      const y = Math.floor(i / 4 / width);
      n++;
      sumX += (i / 4) % width;
      sumY += y;
      top = Math.min(top, y);
    }
    return { red: n ? { n, x: sumX / n, y: sumY / n, top } : null, black: dark };
  }, shot);
}
export const redAt = async (page) => (await look(page)).red;
export const black = async (page) => (await look(page)).black;

export const PHOTO = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><circle cx="100" cy="100" r="80" fill="green"/></svg>';
export const qr = (more = '', file = 'qr') => `<div style="width:240px;height:240px;background:url(/${file}.png) no-repeat;${more}"></div>`;

// Serves `pages` and the codes named in `codes`, with a browser to open them in.
// `answer(req, res)` may handle a request itself by returning true.
export async function startSite(pages, codes, { answer = () => false, ...options } = {}) {
  const pictures = {};
  for (const [name, text] of Object.entries(codes)) pictures[`/${name}.png`] = await qrPng(text);
  const requests = [];
  const site = http.createServer((req, res) => {
    requests.push(req.url);
    if (answer(req, res)) return;
    const path = req.url.split('?')[0];
    if (pictures[path]) return void res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }).end(pictures[path]);
    if (path === '/photo.svg') return void res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' }).end(PHOTO);
    if (!pages[path]) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html>${pages[path]}`);
  });
  const port = await listen(site);
  const args = (options.args ?? []).map((arg) => arg.replace('PORT', port));
  const { context, worker } = await launch({ ...options, args });
  return {
    context, worker, port, requests,
    async open(path) {
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${port}${path}`);
      return page;
    },
    async close() {
      await context.close();
      site.closeAllConnections();
      site.close();
    },
    // Also cleans up after a test that failed part-way.
    async closePages() { for (const page of context.pages().slice(1)) await page.close(); },
  };
}

export const covered = async (page, message = 'no cover appeared') => {
  let spot;
  await until(async () => { spot = await redAt(page); return spot?.n > 3000; }, message, 6000);
  return spot;
};
export const uncovered = (page, message) => until(async () => !(await redAt(page)), message, 6000);

// Fails if the code can be seen in more than one of many looks. One look can
// fall in the moment between a code moving and its cover catching up.
export async function staysCovered(page, looks = 8, gap = 150) {
  let seen = 0;
  for (let i = 0; i < looks; i++) {
    if (await black(page) > 3000) seen++;
    await page.waitForTimeout(gap);
  }
  assert.ok(seen <= 1, `the code was visible in ${seen} of ${looks} looks`);
}

// Drives the panel that hangs from the toolbar. Playwright does not list it as
// a page, so this talks to it over the browser's debugging protocol.
export async function panel(page) {
  const browser = await page.context().newCDPSession(page);
  const find = async () => (await browser.send('Target.getTargets')).targetInfos.find((t) => t.type === 'page' && t.url.endsWith('/warning.html'));
  let target;
  await until(async () => (target = await find()), 'the panel did not open', 5000);
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId: target.targetId, flatten: false });
  const waiting = new Map();
  const errors = [];
  let lastId = 0;
  browser.on('Target.receivedMessageFromTarget', ({ sessionId: from, message }) => {
    if (from !== sessionId) return;
    const { id, method, params, result, error } = JSON.parse(message);
    if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description);
    if (method === 'Log.entryAdded' && params.entry.level === 'error') errors.push(params.entry.text);
    if (id) waiting.get(id)?.(error ? Promise.reject(new Error(error.message)) : result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++lastId;
    waiting.set(id, resolve);
    browser.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) }).catch(reject);
  });
  await send('Runtime.enable');
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const at = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
  return {
    errors,
    evaluate,
    text: (selector) => evaluate(`${at(selector)}.textContent`),
    shown: (selector) => evaluate(`${at(selector)}.checkVisibility()`),
    // The panel may close before it can answer.
    click: (selector) => Promise.race([evaluate(`${at(selector)}.click()`), new Promise((r) => setTimeout(r, 500))]).catch(() => {}),
    press: async (key) => {
      const code = { Tab: 9, Enter: 13 }[key];
      const event = { key, code: key, windowsVirtualKeyCode: code, ...(key === 'Enter' ? { text: '\r' } : {}) };
      await send('Input.dispatchKeyEvent', { type: 'keyDown', ...event });
      // Pressing Enter may close the panel before it can answer.
      await Promise.race([send('Input.dispatchKeyEvent', { type: 'keyUp', ...event }), new Promise((r) => setTimeout(r, 300))]).catch(() => {});
    },
    ready: () => until(() => evaluate(`document.body.dataset.state === 'done'`), 'the check did not finish'),
    isOpen: async () => !!(await find()),
    screenshot: async () => Buffer.from((await send('Page.captureScreenshot')).data, 'base64'),
  };
}
