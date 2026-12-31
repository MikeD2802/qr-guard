import { cautions, describe, splitAtSite, visible } from './describe.js';
import { followRedirects } from './redirects.js';

const $ = (id) => document.getElementById(id);
const NOTE = 'You have not opened anything yet. QR Guard cannot tell whether a site is honest, so only continue if you know it.';

$('close').addEventListener('click', () => window.close());
$('close').focus();
// Another cover was clicked, and its panel takes the place of this one.
chrome.runtime.onMessage.addListener((message) => { if (message.type === 'close') window.close(); });

const slow = setTimeout(showLoading, 50); // Not when the answer is immediate.
const finding = await chrome.runtime.sendMessage({ type: 'finding' });
clearTimeout(slow);
document.body.classList.remove('loading');
if (finding?.text) await present(finding);
else showNothing(finding?.idle);
$('busy').hidden = true;
document.body.dataset.state = 'done';

function showLoading() {
  document.body.classList.add('loading');
  $('title').textContent = 'QR code blocked';
  $('status').textContent = 'Reading the code…';
  $('note').textContent = NOTE;
  for (const id of ['busy', 'trail', 'note', 'go', 'show']) $(id).hidden = false;
  $('go').textContent = 'Continue';
  $('go').disabled = true;
  $('show').disabled = true;
}

function showNothing(idle) {
  $('title').textContent = idle ? 'QR Guard is on' : 'QR code not found';
  $('status').textContent = idle
    ? 'QR codes on web pages are covered. Click a cover to see where its code leads.'
    : 'The code is no longer there. If you still see a cover, click it again.';
  for (const id of ['trail', 'note', 'go', 'show']) $(id).hidden = true;
}

async function present({ text, tabId }) {
  const { url, whole, label, content } = describe(text);
  $('title').textContent = 'QR code blocked';
  if (whole) writeAddress($('content'), url);
  else $('content').textContent = visible(content);
  $('show').disabled = false;
  $('show').addEventListener('click', async () => {
    await chrome.tabs.sendMessage(tabId, { type: 'show', text }, { frameId: 0 }).catch(() => {});
    window.close();
  });
  for (const id of ['trail', 'note', 'show']) $(id).hidden = false;
  if (url) {
    $('note').textContent = NOTE;
    await check(url, whole);
  } else {
    $('status').textContent = 'This is not a web link.';
    $('destination').textContent = label;
    $('note').textContent = 'Nothing in this code has been opened or run.';
    $('go').hidden = true;
  }
}

// Writes an address with its site emphasised, because the rest can be made to
// look like another site.
function writeAddress(element, url) {
  const [before, host, after] = splitAtSite(url);
  const site = document.createElement('strong');
  site.textContent = visible(host);
  element.replaceChildren(visible(before), site, visible(after));
}

function listCautions(items) {
  $('cautions').replaceChildren(...items.map((text) => {
    const li = document.createElement('li');
    li.textContent = text;
    return li;
  }));
}

function offer(url) {
  $('destination').textContent = visible(url.host);
  $('go').hidden = false;
  $('go').textContent = `Continue to ${visible(url.host, 60)}`;
  $('go').onclick = async () => {
    await chrome.tabs.create({ url: url.href });
    window.close();
  };
}

async function check(url, whole) {
  offer(url);
  listCautions(cautions(url));
  // Do not let the user continue to an address that is about to change.
  $('go').disabled = true;
  $('busy').hidden = false;
  $('status').textContent = 'Checking where this leads…';
  if (!whole) $('hops-title').textContent = 'The link in it, and where it leads';
  const { hops, problem } = await followRedirects(url, (hop) => {
    // The code itself already shows the first address, unless it has other text.
    if (hop === url && whole) return;
    const li = document.createElement('li');
    li.className = 'address';
    writeAddress(li, hop);
    $('hops').append(li);
    $('redirects').hidden = false;
  });
  const final = hops.at(-1);
  offer(final);
  const atEnd = cautions(final);
  const atStart = final === url ? [] : cautions(url).filter((c) => !atEnd.includes(c)).map((c) => `First address: ${c}`);
  const stopped = problem ? [`The check stopped because ${visible(problem, 200)}. The real destination may be different.`] : [];
  listCautions([...stopped, ...atEnd, ...atStart]);
  if (problem) $('status').textContent = 'The check could not finish. Last known site:';
  else $('status').textContent = final === url ? 'It goes straight to' : 'It redirects you to';
  $('go').disabled = false;
}
