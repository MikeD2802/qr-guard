import { prepareZXingModule, readBarcodes } from './vendor/zxing/reader/index.js';

const MAX_SIDE = 2600;
const GRID = 24;

// The colour of the cover's faint strip. A screenshot is exact, so the part of
// the code under the strip can be recovered from it. Keep in step with the
// cover style in content.js.
const COVER = { red: 122, green: 23, blue: 18, opacity: 0.985 };
const COVER_LEVEL = ((COVER.red + COVER.green + COVER.blue) / 3) * COVER.opacity;

prepareZXingModule({
  overrides: { locateFile: () => chrome.runtime.getURL('vendor/zxing/reader/zxing_reader.wasm') },
});

export async function readScreenshot(dataUrl) {
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

// Decodes pixels only. The text found is returned as data and never acted on.
// Rectangles are fractions of the picture.
export async function findCodes(image) {
  const results = await readBarcodes(image, {
    formats: ['QRCode', 'MicroQRCode', 'RMQRCode'],
    tryHarder: true,
    tryInvert: true,
    tryRotate: true,
  });
  return results.filter((r) => r.isValid).map((r) => {
    const points = Object.values(r.position);
    const x = Math.min(...points.map((p) => p.x)) / image.width;
    const y = Math.min(...points.map((p) => p.y)) / image.height;
    return {
      text: r.text,
      x,
      y,
      w: Math.max(...points.map((p) => p.x)) / image.width - x,
      h: Math.max(...points.map((p) => p.y)) / image.height - y,
    };
  });
}

// A coarse picture of an area: the brightness (0 to 1) of each grid cell, or
// null where it cannot be known. With `strip`, the see-through part of a cover
// on this area, it describes what is underneath, skipping the white lettering.
export function fingerprint(image, area, strip) {
  const { data, width, height } = image;
  const cells = [];
  const outside = (x0, y0, x1, y1) => strip
    && (x0 < strip.x * width || y0 < strip.y * height || x1 > (strip.x + strip.w) * width || y1 > (strip.y + strip.h) * height);
  for (let row = 0; row < GRID; row++) {
    for (let column = 0; column < GRID; column++) {
      const x0 = Math.max(0, Math.floor((area.x + (area.w * column) / GRID) * width));
      const x1 = Math.min(width, Math.ceil((area.x + (area.w * (column + 1)) / GRID) * width));
      const y0 = Math.max(0, Math.floor((area.y + (area.h * row) / GRID) * height));
      const y1 = Math.min(height, Math.ceil((area.y + (area.h * (row + 1)) / GRID) * height));
      if (x1 <= x0 || y1 <= y0 || outside(x0, y0, x1, y1)) {
        cells.push(null);
        continue;
      }
      let sum = 0;
      let used = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * width + x) * 4;
          let level = (data[i] + data[i + 1] + data[i + 2]) / 3;
          if (strip) {
            level = (level - COVER_LEVEL) / (1 - COVER.opacity);
            if (level < -200 || level > 455) continue;
          }
          sum += level;
          used++;
        }
      }
      cells.push(used > ((x1 - x0) * (y1 - y0)) / 2 ? Math.round((sum / used / 255) * 1000) / 1000 : null);
    }
  }
  return cells;
}
