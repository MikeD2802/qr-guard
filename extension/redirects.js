// Follows a link's redirects from the browser without opening it. Each step is
// a bare request: no cookies, no referrer, nothing rendered, run or saved.
// Chrome's webRequest events show where each reply points.

const MAX_HOPS = 10;
const HOP_TIMEOUT = 8000;
const MAX_HTML = 256 * 1024;

const PRIVATE_NAME = /(^|\.)(localhost|local|internal|lan|home|corp|home\.arpa)\.?$/i;
const PRIVATE_IP = /^(0|10|127|169\.254|172\.(1[6-9]|2\d|3[01])|192\.168|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.[\d.]+$|^\[(::|f[cde])/i;

function refusal(url) {
  if (!['http:', 'https:'].includes(url.protocol)) return `it leads to a non-web address (${url.protocol})`;
  const { hostname } = url;
  if (PRIVATE_NAME.test(hostname) || PRIVATE_IP.test(hostname) || !/[.:]/.test(hostname)) return 'it points to a private network';
  return null;
}

const REASONS = [
  [/NAME_NOT_RESOLVED/, 'the site does not exist'],
  [/_REDIRECT/, 'it redirects to an app or some other non-web address'],
  [/CERT|SSL/, "the site's security certificate is not valid"],
  [/INTERNET_DISCONNECTED/, 'you are offline'],
  [/BLOCKED/, 'the browser or another extension blocked it'],
  [/TIMED_OUT/, 'the site took too long to answer'],
  [/REFUSED|RESET|CLOSED|EMPTY_RESPONSE|UNREACHABLE/, 'the site did not answer'],
  // Chrome gives no better reason when a public name leads to a local device.
  [/ERR_FAILED/, 'the browser refused to connect, which can mean it points to a private network'],
];

// "0; url=https://example.com/" as used by Refresh headers and meta tags.
function refreshTarget(content, base) {
  const target = /^\s*[\d.]*\s*[;,]\s*(?:url\s*=\s*)?(["']?)(.+?)\1\s*$/i.exec(content ?? '')?.[2];
  if (!target) return null;
  const url = new URL(target, base);
  return url.href.split('#')[0] === base.href.split('#')[0] ? null : url;
}

async function readStart(response) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let text = '';
  while (text.length < MAX_HTML) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  return text;
}

// Collects what Chrome reports about this page's own requests. The page makes
// one request at a time, so everything reported belongs to that one.
async function watchRequests() {
  const tabId = (await chrome.tabs.getCurrent())?.id ?? chrome.tabs.TAB_ID_NONE; // The panel is not a tab.
  const filter = { urls: ['<all_urls>'], tabId };
  const { onBeforeRedirect, onErrorOccurred } = chrome.webRequest;
  let hop;
  const begin = () => {
    hop = {};
    hop.redirect = new Promise((resolve) => { hop.redirected = resolve; });
    hop.failure = new Promise((resolve) => { hop.failed = resolve; });
    return hop;
  };
  begin();
  const ours = ({ initiator }) => initiator === location.origin;
  const onRedirect = (details) => { if (ours(details)) hop.redirected(new URL(details.redirectUrl)); };
  // An abort is this file finishing with the request before.
  const onError = (details) => { if (ours(details) && !/ERR_ABORTED/.test(details.error)) hop.failed(details.error); };
  onBeforeRedirect.addListener(onRedirect, filter);
  onErrorOccurred.addListener(onError, filter);
  await chrome.tabs.getCurrent(); // Once this answers, the listeners are in place.
  return {
    begin,
    stop() {
      onBeforeRedirect.removeListener(onRedirect);
      onErrorOccurred.removeListener(onError);
    },
  };
}

// Chrome may report on a request just after the request itself settles.
const soon = (report) => Promise.race([report, new Promise((resolve) => setTimeout(resolve, 1000))]);

// Returns the next address, or null when a normal page answered.
async function step(url, hop) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), HOP_TIMEOUT);
  try {
    // Chrome refuses to fetch an address with a name and password in it.
    const address = new URL(url);
    address.username = '';
    address.password = '';
    const response = await fetch(address, {
      redirect: 'manual',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: abort.signal,
      // Chrome then refuses to connect if the name leads to a local device. An
      // https request needs no such check: a local device cannot present a
      // valid certificate for the name, so nothing is ever sent to it.
      ...(url.protocol === 'http:' ? { targetAddressSpace: 'public' } : {}),
    });
    if (response.type === 'opaqueredirect') {
      const next = await soon(hop.redirect);
      if (!next) throw new Error('it redirects to an unreadable address');
      return next;
    }
    if (response.status >= 400) throw new Error(`the site answered with an error (${response.status})`);
    const refresh = refreshTarget(response.headers.get('refresh'), url);
    if (refresh) return refresh;
    if (!/html/i.test(response.headers.get('content-type') ?? '')) return null;
    // A parsed document is inert: its scripts, images and styles never load.
    const page = new DOMParser().parseFromString(await readStart(response), 'text/html');
    const meta = [...page.querySelectorAll('meta[http-equiv][content]')].find((m) => /^refresh$/i.test(m.httpEquiv));
    return refreshTarget(meta?.content, url);
  } catch (error) {
    if (abort.signal.aborted) throw new Error('the site took too long to answer');
    if (error.name !== 'TypeError') throw error;
    const reason = await soon(hop.failure);
    throw new Error(REASONS.find(([pattern]) => pattern.test(reason))?.[1] ?? 'the site could not be reached');
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}

// `hops` lists every web address visited, starting with the first. `problem`
// says why the trail stopped before a normal page answered.
export async function followRedirects(start, onHop = () => {}) {
  const hops = [start];
  onHop(start);
  const watch = await watchRequests();
  try {
    for (;;) {
      const url = hops.at(-1);
      const refused = refusal(url);
      if (refused) return { hops, problem: refused };
      const next = await step(url, watch.begin());
      if (!next) return { hops, problem: null };
      if (!['http:', 'https:'].includes(next.protocol)) return { hops, problem: refusal(next) };
      if (hops.length > MAX_HOPS) return { hops, problem: 'it redirects too many times' };
      hops.push(next);
      onHop(next);
    }
  } catch (error) {
    return { hops, problem: error.message };
  } finally {
    watch.stop();
  }
}
