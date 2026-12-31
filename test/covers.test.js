// Whether a cover stays with its code, and leaves with it.
import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { covered, qr, redAt, startSite, staysCovered, uncovered, until } from './helpers.js';

const LINK = 'https://x.test/1';
const CANVAS = `<canvas id=c width=240 height=240></canvas><script>const i=new Image();i.onload=()=>c.getContext('2d').drawImage(i,0,0);i.src='/qr.png'</script>`;
const pages = {
  '/background': qr(),
  '/canvas': CANVAS,
  '/large': '<body style="margin:0"><img src=/qr.png width=640 style="margin:20px">',
  '/sheer': '<body style="margin:0"><img src=/qr.png width=640><div style="position:fixed;inset:0;background:rgb(122 23 18 / .985)"></div>',
  '/pane': '<body style="margin:0"><div style="height:200px;background:#cde">Toolbar</div><div id=p style="height:400px;overflow:auto"><img src=/qr.png style="display:block"><div style="height:2000px"></div></div>',
  '/carousel': '<body style="margin:0"><div style="width:300px;height:300px;overflow:hidden"><div id=strip style="display:flex;width:900px"><div style="width:300px;height:300px;flex:none"></div><img src=/qr.png style="flex:none"></div></div>',
  '/behind': '<img src=/qr.png><div id=m style="position:fixed;inset:0;background:#cde;z-index:99">Cookies</div>',
  '/tall': `<body style="margin:0;height:4000px">${qr('margin-top:200px')}`,
  '/fixed': `<body style="margin:0;height:4000px">${qr('position:fixed;left:20px;top:20px;pointer-events:none')}`,
  '/zoomed': '<html style="zoom:1.5"><body style="margin:0"><img src=/qr.png style="margin:100px 0 0 100px">',
  '/pinch': `<body style="margin:0">${qr('margin:200px 0 0 300px')}`,
  '/fullscreen': '<div id=s style="background:#fff"><img src=/qr.png></div><button id=b onclick="s.requestFullscreen()">Full</button>',
};

let site;
before(async () => { site = await startSite(pages, { qr: LINK }); });
after(() => site?.close());
afterEach(() => site.closePages());

// The cover's centre should be on the code's centre.
async function assertAligned(page, code) {
  let distance;
  await until(async () => {
    const spot = await redAt(page);
    distance = spot && Math.hypot(spot.x - code.x, spot.y - code.y);
    return distance !== null && distance < 12;
  }, `the cover is not on its code`, 5000);
}

test('a cover moves with its code when the page scrolls', async () => {
  const page = await site.open('/tall');
  await covered(page);
  await page.evaluate(() => scrollTo(0, 130));
  await page.waitForTimeout(60); // Sooner than a new screenshot could explain.
  await assertAligned(page, { x: 120, y: 190 });
  await staysCovered(page, 5);
});

test('a code fixed to the window keeps exactly one cover', async () => {
  const page = await site.open('/fixed');
  const { n } = await covered(page);
  for (const y of [150, 300, 600, 150]) {
    await page.evaluate((to) => scrollTo(0, to), y);
    await page.waitForTimeout(700);
    await assertAligned(page, { x: 140, y: 140 });
  }
  assert.ok(Math.abs((await redAt(page)).n - n) < n / 10, 'there are extra covers');
});

test('covers line up on a page with its own zoom', async () => {
  const page = await site.open('/zoomed');
  await covered(page);
  await assertAligned(page, { x: 330, y: 330 });
});

test('covers line up while pinch zoomed', async () => {
  const page = await site.open('/pinch');
  const devtools = await site.context.newCDPSession(page);
  await devtools.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1.6 });
  await covered(page);
  await page.waitForTimeout(1500);
  await assertAligned(page, await page.evaluate(() => {
    const b = document.querySelector('div').getBoundingClientRect();
    const v = visualViewport;
    return { x: (b.x + b.width / 2 - v.offsetLeft) * v.scale, y: (b.y + b.height / 2 - v.offsetTop) * v.scale };
  }));
});

test('a cover is cut off with its code when a panel scrolls', async () => {
  const page = await site.open('/pane');
  await covered(page);
  await page.evaluate(() => { document.getElementById('p').scrollTop = 150; });
  await until(async () => (await redAt(page))?.top >= 199, 'the cover floats over the toolbar', 3000);
  await page.evaluate(() => { document.getElementById('p').scrollTop = 260; });
  await uncovered(page, 'the cover outlived its code');
  await page.evaluate(() => { document.getElementById('p').scrollTop = 0; });
  await covered(page);
});

test('no cover for an off-screen slide until it is shown', async () => {
  const page = await site.open('/carousel');
  await page.waitForTimeout(1200);
  assert.equal(await redAt(page), null);
  await page.evaluate(() => { document.getElementById('strip').style.transform = 'translateX(-300px)'; });
  await covered(page);
});

test('no cover for a code behind something else', async () => {
  const page = await site.open('/behind');
  await page.waitForTimeout(1200);
  assert.equal(await redAt(page), null);
  await page.evaluate(() => document.getElementById('m').remove());
  await covered(page);
  await page.evaluate(() => {
    const m = document.createElement('div');
    m.style = 'position:fixed;inset:0;background:#cde;z-index:99';
    document.body.append(m);
  });
  await uncovered(page, 'the cover shows through what now hides its code');
});

test('a cover goes away when its code does', async () => {
  const page = await site.open('/canvas');
  await covered(page);
  await page.evaluate(() => {
    const context = document.getElementById('c').getContext('2d');
    context.fillStyle = 'green';
    context.fillRect(0, 0, 240, 240);
  });
  await uncovered(page, 'the cover stayed over an ordinary picture');
});

test('a covered code cannot be read, however much the contrast is raised', async () => {
  const reader = await site.context.newPage();
  await reader.goto(site.worker.url().replace('background.js', 'warning.html'));
  // Stretches each shade between `low` and `high` to the full range, exactly.
  const attack = async (page) => {
    const shot = (await page.screenshot()).toString('base64');
    return reader.evaluate(async (data) => {
      const { findCodes, readScreenshot } = await import('./decode.js');
      const shades = [[0, 255]];
      for (let low = 40; low < 65; low++) for (const range of [1, 2, 4, 8]) shades.push([low, low + range]);
      const image = await readScreenshot(`data:image/png;base64,${data}`);
      for (const [low, high] of shades) {
        const copy = new ImageData(new Uint8ClampedArray(image.data), image.width);
        for (let i = 0; i < copy.data.length; i += 4) {
          const level = (image.data[i] + image.data[i + 1] + image.data[i + 2]) / 3;
          copy.data.fill(((level - low) / (high - low)) * 255, i, i + 3);
        }
        if ((await findCodes(copy)).length) return `read at ${low} to ${high}`;
      }
      return 'unreadable';
    }, shot);
  };
  const page = await site.open('/large');
  await covered(page);
  await page.waitForTimeout(1000);
  assert.equal(await attack(page), 'unreadable');
  // The same attack does read a code under a plain see-through layer.
  assert.match(await attack(await site.open('/sheer')), /^read/);
});

test('covers a code in fullscreen', async () => {
  const page = await site.open('/fullscreen');
  await covered(page);
  await page.click('#b');
  await until(() => page.evaluate(() => !!document.fullscreenElement), 'not fullscreen');
  await covered(page, 'no cover in fullscreen');
  await staysCovered(page);
});

test('recognises its covers on a wide-colour, high-density screen', async () => {
  const wide = await startSite(pages, { qr: LINK }, { args: ['--force-color-profile=display-p3-d65', '--force-device-scale-factor=2'] });
  try {
    const page = await wide.open('/background');
    await covered(page);
    await staysCovered(page, 25, 150);
    assert.ok(await redAt(page));
  } finally {
    await wide.close();
  }
});
