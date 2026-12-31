// Finds and covers codes however a page draws them.
import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import QRCode from 'qrcode';
import { covered, qr, startSite, staysCovered } from './helpers.js';

const LINK = 'https://x.test/1';
const SCROLLER = '<script>let n=0;setInterval(()=>scrollTo(0,n++%60),30)</script>';
const CANVAS = `<canvas id=c width=240 height=240></canvas><script>const i=new Image();i.onload=()=>c.getContext('2d').drawImage(i,0,0);i.src='/qr.png'</script>`;
function table() {
  const { size, data } = QRCode.create(LINK).modules;
  const cell = (y) => (_, x) => `<td style="background:${data[y * size + x] ? '#000' : '#fff'}">`;
  return `<style>td{width:6px;height:6px;padding:0}</style><table cellspacing=0 style="margin:40px">${
    Array.from({ length: size }, (_, y) => `<tr>${Array.from({ length: size }, cell(y)).join('')}</tr>`).join('')}</table>`;
}
const svg = await QRCode.toString(LINK, { type: 'svg', margin: 2, width: 240 });

const kinds = {
  '/image': '<img src=/qr.png>',
  '/late': `<body><script>setTimeout(()=>{const i=new Image();i.src='/qr.png';document.body.append(i)},300)</script>`,
  '/svg': `<div style="width:240px">${svg}</div>`,
  '/background': qr(),
  '/table': table(),
  '/canvas': CANVAS,
  '/frame': '<iframe src=/image width=400 height=300></iframe>',
  '/shadow': `<div id=h></div><script>h.attachShadow({mode:'closed'}).innerHTML='<img src=/qr.png>'</script>`,
  '/dialog': '<dialog id=d><img src=/qr.png></dialog><script>setTimeout(()=>d.showModal(),300)</script>',
  '/clipped-dialog': '<div style="transform:translateX(0);overflow:hidden;height:50px"><dialog id=d><img src=/qr.png></dialog></div><script>d.showModal()</script>',
  '/no-pointer': '<div style="position:relative;width:300px;height:300px"><div style="position:absolute;inset:0;background:#eee"></div><img style="position:relative;pointer-events:none" src=/qr.png></div>',
  '/rewritten': `<p>x</p><script>onload=()=>setTimeout(()=>{document.open();document.write('<img src=/qr.png>');document.close()},300)</script>`,
  '/clobbered': `<body><img name=documentElement hidden><img name=visibilityState hidden>${qr()}`,
  '/scrolling': `<body style="height:3000px">${qr()}${SCROLLER}`,
  '/scrolling-frame': `<iframe src=/background width=300 height=300></iframe><iframe src=/scroller width=300 height=60></iframe>`,
  '/file.svg': null,
};
const pages = { ...kinds, '/scroller': `<body style="height:3000px">news${SCROLLER}` };

let site;
before(async () => {
  site = await startSite(pages, { qr: LINK }, {
    answer: (req, res) => req.url === '/file.svg' && !!res.writeHead(200, { 'content-type': 'image/svg+xml' }).end(svg),
  });
});
after(() => site?.close());
afterEach(() => site.closePages());

for (const path of Object.keys(kinds)) {
  test(`covers the code: ${path}`, async () => {
    const page = await site.open(path);
    const spot = await covered(page);
    assert.ok(spot.n > 9000, 'the cover is too small');
    await staysCovered(page);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}${path}.png` });
  });
}

