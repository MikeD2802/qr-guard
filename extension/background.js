import { findCodes, fingerprint, readScreenshot } from './decode.js';
import { describe, visible } from './describe.js';

const handlers = { sweep, frameChanged, openPanel, found };

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  // The panel asks what to show. Content scripts cannot: they have a tab's URL.
  if (message.type === 'finding' && sender.url?.startsWith(chrome.runtime.getURL('warning.html'))) {
    takeFinding().then(reply);
    return true;
  }
  if (sender.id !== chrome.runtime.id || !sender.tab || !Object.hasOwn(handlers, message.type)) return;
  handlers[message.type](message, sender).then(
    () => reply({ ok: true }),
    (error) => reply({ ok: false, error: String(error?.message ?? error) }),
  );
  return true;
});

const askPage = (tabId, message) => chrome.tabs.sendMessage(tabId, message, { frameId: 0 });

// Chrome allows two screenshots per second.
const SWEEP_GAP = 550;
let nextSweep = 0;
const pending = new Map(); // tab id -> the sweep in progress
const previous = new Map(); // tab id -> the last screenshot, to skip repeats
chrome.tabs.onRemoved.addListener((tabId) => previous.delete(tabId));

function sweep(_message, { tab }) {
  if (!pending.has(tab.id)) {
    pending.set(tab.id, runSweep(tab.id).finally(() => pending.delete(tab.id)));
  }
  return pending.get(tab.id);
}

async function runSweep(tabId) {
  const wait = nextSweep - Date.now();
  nextSweep = Math.max(Date.now(), nextSweep) + SWEEP_GAP;
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));

  const tab = await chrome.tabs.get(tabId);
  if (!tab.active) return;
  const before = await askPage(tabId, { type: 'prepare' });
  let shot;
  let after;
  try {
    shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  } finally {
    after = await askPage(tabId, { type: 'captured' });
  }
  // If the user switched tabs meanwhile, the picture is of some other page.
  if (!(await chrome.tabs.get(tabId)).active) return;

  // A refreshed page can look the same as before but has no covers yet.
  const key = JSON.stringify([before.pageId, before.view, before.covers]);
  const last = previous.get(tabId);
  if (last?.shot === shot && last.key === key) return;
  previous.set(tabId, { shot, key });

  const image = await readScreenshot(shot);
  const { view } = before;
  const toPage = (r) => ({ x: view.left + r.x * view.width, y: view.top + r.y * view.height, w: r.w * view.width, h: r.h * view.height });
  const toPicture = (r) => ({ x: (r.x - view.left) / view.width, y: (r.y - view.top) / view.height, w: r.w / view.width, h: r.h / view.height });
  await askPage(tabId, {
    type: 'result',
    scroll: { x: (view.scrollX + after.scrollX) / 2, y: (view.scrollY + after.scrollY) / 2 },
    peeked: before.peeked,
    codes: (await findCodes(image)).map((code) => ({
      text: code.text,
      label: visible(describe(code.text).label, 80),
      rect: toPage(code),
      print: fingerprint(image, code),
    })),
    prints: before.covers.map(({ id, rect, strip }) => ({ id, print: fingerprint(image, toPicture(rect), toPicture(strip)) })),
  });
}

async function frameChanged(_message, { tab }) {
  await askPage(tab.id, { type: 'frameChanged' });
}

// The address and the Continue button live in a panel that belongs to the
// browser, where the web page cannot read, restyle, cover or click them. It
// opens at once and waits for the code to be read again.
let clicked = null; // The latest click on a cover, until the panel takes it.

async function openPanel(_message, { tab }) {
  clicked?.resolve(null);
  const mine = { tabId: tab.id };
  mine.finding = new Promise((resolve) => { mine.resolve = resolve; });
  clicked = mine;
  setTimeout(() => mine.resolve(null), 5000);
  await chrome.runtime.sendMessage({ type: 'close' }).catch(() => {}); // A panel still open.
  // A fullscreen browser can hide the toolbar, and then there is nothing to
  // open from. A separate window would fill the screen on some systems.
  const { state } = await chrome.windows.get(tab.windowId);
  if (state === 'fullscreen') {
    if (await tryPanel(tab.windowId, 2)) return;
    await chrome.windows.update(tab.windowId, { state: 'maximized' });
  }
  if (await tryPanel(tab.windowId, 12)) return;
  await chrome.windows.create({ url: chrome.runtime.getURL('warning.html'), type: 'popup', state: 'normal', width: 400, height: 640 });
}

async function tryPanel(windowId, tries) {
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise((resolve) => setTimeout(resolve, 150));
    try {
      await chrome.action.openPopup({ windowId });
      return true;
    } catch { /* Try again. */ }
  }
  return false;
}

async function found({ text }, { tab }) {
  if (clicked?.tabId === tab.id) clicked.resolve(text === null ? null : { text: String(text).slice(0, 8000), tabId: tab.id });
}

async function takeFinding() {
  const taken = clicked;
  if (!taken) return { idle: true };
  const finding = await taken.finding;
  if (clicked === taken) clicked = null;
  return finding;
}
