// The redirect check runs in a real extension page against real servers.
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { launch, listen } from './helpers.js';

let site, device, context, page, port, devicePort;
let requests = [];
let deviceRequests = 0;
const html = (body) => [200, { 'content-type': 'text/html' }, body];
const replies = {
  '/end': html('<p>Hello'),
  '/one': [301, { location: '/two' }],
  '/two': [307, { location: '//other.test:PORT/end' }],
  '/loop': [302, { location: '/loop?again' }],
  '/loop?again': [302, { location: '/loop' }],
  '/header': [200, { refresh: '0; url=/end' }],
  '/meta': html('<head><noscript><META http-equiv="Refresh" content="0;URL=\'/end\'"></noscript><script>window.opener=null</script>'),
  '/reload': html('<meta http-equiv=refresh content="300">'),
  '/reload-self': html('<meta http-equiv=refresh content="5;url=/reload-self">'),
  '/accent': [302, { location: Buffer.from('/café').toString('latin1') }],
  '/caf%C3%A9': html('ok'),
  '/limited': [429, {}],
  '/router': [302, { location: 'http://192.168.1.1/reboot' }],
  '/rebound': [302, { location: 'http://looks-public.test:DEVICE/reboot' }],
  '/script': [302, { location: 'javascript:alert(1)' }],
  '/cookie': [200, { 'set-cookie': 'session=1; Path=/', 'content-type': 'text/html' }, 'in'],
  '/file': [200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename=a.exe' }, 'MZ'],
  '/active': html('<script src=/ran.js></script><img src=/ran.png onerror=x><iframe src=/ran.html></iframe>'),
};

before(async () => {
  site = http.createServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers });
    if (req.url === '/switch') return req.socket.end('HTTP/1.1 101 Switching Protocols\r\n\r\n');
    const [status, headers, body] = replies[req.url] ?? [404, {}];
    const filled = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, v.replace('PORT', port).replace('DEVICE', devicePort)]));
    return res.writeHead(status, filled).end(body);
  });
  device = http.createServer((_req, res) => { deviceRequests++; res.end('rebooting'); });
  [port, devicePort] = [await listen(site), await listen(device)];
  // Chrome sees the site as a public address and the device as a local one.
  const launched = await launch({ args: [
    '--host-resolver-rules=MAP *.test 127.0.0.1',
    `--ip-address-space-overrides=127.0.0.1:${port}=public,127.0.0.1:${devicePort}=local`,
  ] });
  context = launched.context;
  page = await context.newPage();
  await page.goto(launched.worker.url().replace('background.js', 'warning.html'));
});
after(async () => {
  await context?.close();
  for (const server of [site, device]) { server.closeAllConnections(); server.close(); }
});

async function follow(path) {
  requests = [];
  const { hops, problem } = await page.evaluate(async (start) => {
    const { followRedirects } = await import('./redirects.js');
    const result = await followRedirects(new URL(start));
    return { hops: result.hops.map(String), problem: result.problem };
  }, `http://short.test:${port}${path}`);
  return { hops: hops.map((h) => h.replace(`:${port}`, '').replace('http://', '')), problem };
}

test('lists every redirect, whichever way the site does it', async () => {
  assert.deepEqual(await follow('/one'), { hops: ['short.test/one', 'short.test/two', 'other.test/end'], problem: null });
  assert.deepEqual(await follow('/header'), { hops: ['short.test/header', 'short.test/end'], problem: null });
  assert.deepEqual(await follow('/meta'), { hops: ['short.test/meta', 'short.test/end'], problem: null });
  assert.deepEqual(await follow('/accent'), { hops: ['short.test/accent', 'short.test/caf%C3%A9'], problem: null });
  assert.deepEqual((await follow('/one#invite=1')).hops.at(-1), 'other.test/end#invite=1');
});

test('checks links that hide the real site behind an @ sign', async () => {
  const { hops, problem } = await page.evaluate(async (port) => {
    const { followRedirects } = await import('./redirects.js');
    const result = await followRedirects(new URL(`http://bank.example:x@short.test:${port}/two`));
    return { hops: result.hops.map((h) => h.host), problem: result.problem };
  }, port);
  assert.deepEqual({ hops, problem }, { hops: [`short.test:${port}`, `other.test:${port}`], problem: null });
});

test('a page that only reloads itself is not a redirect', async () => {
  for (const path of ['/end', '/reload', '/reload-self', '/file']) {
    assert.deepEqual(await follow(path), { hops: [`short.test${path}`], problem: null }, path);
  }
});

test('says why it could not finish', async () => {
  assert.match((await follow('/loop')).problem, /too many times/);
  assert.match((await follow('/limited')).problem, /429/);
  assert.match((await follow('/script')).problem, /non-web/);
  const missing = await page.evaluate(async () => (await import('./redirects.js')).followRedirects(new URL('http://nothing.invalid/')));
  assert.match(missing.problem, /does not exist/);
});

test('a reply that switches protocols neither hangs the check nor invents a destination', async () => {
  const { hops, problem } = await follow('/switch');
  assert.deepEqual(hops, ['short.test/switch']);
  // Some versions of Chrome turn this reply into an empty page.
  assert.ok(problem === null || problem === 'the site did not answer', problem);
});

test('never reaches devices on the local network', async () => {
  for (const path of ['/router', '/rebound']) {
    const { problem } = await follow(path);
    assert.match(problem, /private network/, path);
  }
  for (const start of ['http://localhost/', 'http://printer/', 'http://nas.local/', `http://127.0.0.1:${devicePort}/`, `http://[::1]:${devicePort}/`]) {
    const { problem } = await page.evaluate(async (s) => (await import('./redirects.js')).followRedirects(new URL(s)), start);
    assert.match(problem, /private network/, start);
  }
  assert.equal(deviceRequests, 0);
});

test('sends no cookies or referrer, and loads nothing from the page', async () => {
  const visitor = await context.newPage();
  await visitor.goto(`http://short.test:${port}/cookie`);
  await visitor.close();
  await follow('/active');
  await page.waitForTimeout(300);
  assert.deepEqual(requests.map((r) => r.url).filter((u) => u !== '/favicon.ico'), ['/active']);
  const { cookie, referer, origin } = requests.find((r) => r.url === '/active').headers;
  assert.deepEqual({ cookie, referer, origin }, { cookie: undefined, referer: undefined, origin: undefined });
});
