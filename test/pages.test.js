// What the extension must not do to pages, and what pages must not do to it.
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, afterEach, before, test } from 'node:test';
import { covered, listen, qr, redAt, startSite, staysCovered, until } from './helpers.js';

const pages = {
  '/blank': '<body>',
  '/written-frame': `<iframe id=f width=300 height=250></iframe><script>const d=f.contentDocument;d.open();d.write('<img id=t src=/photo.svg>');d.close()</script>`,
  '/moved': `<div id=h></div><img id=t src=/photo.svg><script>window.moved=t;setTimeout(()=>h.attachShadow({mode:'open'}).append(moved),20)</script>`,
  '/changing': `<img id=t width=200 height=200 src="/photo.svg?0"><script>let n=0;setInterval(()=>{t.src='/photo.svg?'+n++},100)</script>`,
  '/code': '<div id=toast><img id=t src=/qr.png></div>',
  '/hostile': `<body style="margin:0">${qr()}<div id=jail style="display:none"></div><script>setInterval(()=>{for(const e of document.documentElement.children)if(e.popover)jail.append(e)},50)</script>`,
  '/remover': `<body style="margin:0">${qr()}<script>new MutationObserver(()=>{for(const e of document.documentElement.children)if(e.popover)e.remove()}).observe(document,{childList:true,subtree:true})</script>`,
  '/many': `<body style="margin:0;line-height:0">${'<img src=/qr.png width=80>'.repeat(88)}`,
};

let site;
before(async () => { site = await startSite(pages, { qr: 'https://x.test/1' }); });
after(() => site?.close());
afterEach(() => site.closePages());

for (const path of ['/written-frame', '/moved', '/changing', '/code']) {
  test(`never hides or alters a page's image: ${path}`, async () => {
    const page = await site.open(path);
    const altered = await page.evaluate(async () => {
      const image = () => window.moved ?? document.getElementById('t') ?? document.getElementById('f').contentDocument.getElementById('t');
      const found = new Set();
      const end = performance.now() + 2000;
      while (performance.now() < end) {
        const style = getComputedStyle(image());
        found.add(`${style.opacity} ${style.filter} ${style.visibility} ${image().getAnimations().length} ${image().getAttribute('style')}`);
        await new Promise(requestAnimationFrame);
      }
      return [...found];
    });
    assert.deepEqual(altered, ['1 none visible 0 null']);
  });
}

test('sends no requests for images, so a page cannot aim them anywhere', async () => {
  const page = await site.open('/blank');
  const seen = [];
  const elsewhere = http.createServer((req, res) => { seen.push(req.url); res.writeHead(200, { 'content-type': 'image/svg+xml' }).end(); });
  const port = await listen(elsewhere);
  try {
    site.requests.length = 0;
    await page.evaluate((other) => {
      for (let i = 0; i < 5; i++) document.body.append(Object.assign(new Image(), { src: `/qr.png?${i}` }), Object.assign(new Image(), { src: `${other}/${i}` }));
    }, `http://127.0.0.1:${port}`);
    await covered(page);
    await page.waitForTimeout(1500);
    assert.deepEqual(site.requests.sort(), [0, 1, 2, 3, 4].map((i) => `/qr.png?${i}`));
    assert.deepEqual(seen.sort(), ['/0', '/1', '/2', '/3', '/4']);
  } finally {
    elsewhere.closeAllConnections();
    elsewhere.close();
  }
});

for (const path of ['/hostile', '/remover']) {
  test(`a page cannot uncover a code by moving or removing the cover: ${path}`, async () => {
    const page = await site.open(path);
    await page.waitForTimeout(1500);
    await staysCovered(page);
  });
}

test('is quiet on an idle page and does not hold up its animations', async () => {
  const page = await site.open('/code');
  await covered(page);
  const result = await page.evaluate(async () => {
    let records = 0;
    new MutationObserver((list) => { records += list.length; }).observe(document, { subtree: true, attributes: true, childList: true });
    await new Promise((r) => setTimeout(r, 2500));
    const waiting = document.getElementById('toast').getAnimations({ subtree: true }).length;
    return { records, waiting };
  });
  assert.deepEqual(result, { records: 0, waiting: 0 });
});

test('a page with 88 codes stays smooth', async (t) => {
  const page = await site.open('/many');
  await until(async () => (await redAt(page))?.n > 250000, 'the codes were not covered', 8000);
  await page.waitForTimeout(1500);
  const { fps, blocked } = await page.evaluate(async () => {
    let blockedFor = 0;
    new PerformanceObserver((list) => { for (const e of list.getEntries()) blockedFor += e.duration; }).observe({ entryTypes: ['longtask'] });
    let frames = 0;
    const start = performance.now();
    while (performance.now() - start < 3000) { await new Promise(requestAnimationFrame); frames++; }
    return { fps: Math.round(frames / 3), blocked: Math.round(blockedFor) };
  });
  t.diagnostic(`${fps} frames per second, blocked for ${blocked} ms of 3000`);
  assert.ok(fps > 40, `${fps} frames per second`);
});

test('a page full of photos stays responsive', async (t) => {
  const page = await site.open('/blank');
  const blocked = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(1600, 1200);
    const context = canvas.getContext('2d');
    for (let i = 0; i < 6000; i++) {
      context.fillStyle = `hsl(${Math.random() * 360} 60% ${Math.random() * 100}%)`;
      context.beginPath();
      context.arc(Math.random() * 1600, Math.random() * 1200, Math.random() * 60, 0, 7);
      context.fill();
    }
    const blob = await canvas.convertToBlob({ type: 'image/jpeg' });
    await new Promise((r) => setTimeout(r, 500));
    let total = 0;
    new PerformanceObserver((list) => { for (const e of list.getEntries()) total += e.duration; }).observe({ entryTypes: ['longtask'] });
    for (let i = 0; i < 20; i++) document.body.append(Object.assign(new Image(250), { src: URL.createObjectURL(blob) }));
    await new Promise((r) => setTimeout(r, 3000));
    return Math.round(total);
  });
  t.diagnostic(`blocked for ${blocked} ms`);
  assert.ok(blocked < 700, `blocked for ${blocked} ms`);
});
