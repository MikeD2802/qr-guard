// What a cover says and how it works at every size.
import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { redAt, startSite, uncovered, until } from './helpers.js';

const pages = {
  '/size': `<body style="margin:20px"><canvas id=c width=240 height=240></canvas><script>c.style.width=location.search.slice(1)+'px';const i=new Image();i.onload=()=>c.getContext('2d').drawImage(i,0,0,240,240);i.src='/long.png'</script>`,
};
let site;
before(async () => { site = await startSite(pages, { long: 'https://accounts.google.com.sign-in.secure-session.example/login' }); });
after(() => site?.close());
afterEach(() => site.closePages());

// The lettering must leave enough of the strip free to see through.
for (const size of [60, 90, 130, 170, 200, 240, 400]) {
  test(`a ${size} px cover invites a safe click and still notices changes`, async () => {
    const page = await site.open(`/size?${size}`);
    await until(() => redAt(page), 'no cover appeared');
    await page.waitForTimeout(2500);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/size-${size}.png` });
    const devtools = await site.context.newCDPSession(page);
    const { nodes } = await devtools.send('Accessibility.getFullAXTree');
    const cover = nodes.find((node) => node.role?.value === 'button');
    assert.match(cover.name.value, /^QR code blocked\. .+\. Click to safely see where it leads\.$/);
    await page.evaluate(() => {
      const context = document.getElementById('c').getContext('2d');
      context.fillStyle = 'green';
      context.fillRect(0, 0, 240, 240);
    });
    await uncovered(page, 'the cover stayed over an ordinary picture');
  });
}
