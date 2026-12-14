// OCR for scanned PDFs and image files (PNG, JPG, TIFF, BMP, WEBP).
// Text is recognised locally with Tesseract (no data leaves the machine), then
// the words are grouped back into rows and cells so the normal parsers can read
// them. Results are cached next to the uploaded file, so a RUN does not repeat
// the slow recognition.

import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createWorker } from 'tesseract.js';
import { DATA_DIR } from './store.js';

const require = createRequire(import.meta.url);
const { createCanvas } = require('@napi-rs/canvas');

export const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.tif', '.tiff', '.bmp', '.webp'];

// Scale 2.5 is about 180 dpi: enough for printed statements, fast enough to run.
const RENDER_SCALE = 2.5;
const CACHE_VERSION = 1;

let workerPromise = null;

function getWorker() {
  if (!workerPromise) {
    const cachePath = path.join(DATA_DIR, 'ocr-lang');
    workerPromise = fs.mkdir(cachePath, { recursive: true }).then(() => createWorker('eng', 1, { cachePath }));
    workerPromise.catch(() => {
      workerPromise = null;
    });
  }
  return workerPromise;
}

export async function shutdownOcr() {
  if (!workerPromise) return;
  const w = await workerPromise.catch(() => null);
  workerPromise = null;
  if (w) await w.terminate();
}

// Recognises one image (Buffer, or a canvas) and returns rows of cells.
async function recognizeRows(image) {
  const worker = await getWorker();
  const { data } = await worker.recognize(image, {}, { blocks: true });
  return linesToRows(data);
}

// Groups words into cells: words closer than about one line height form one
// cell, a wider gap starts a new cell (a table column).
export function linesToRows(data) {
  const rows = [];
  for (const block of data.blocks || []) {
    for (const para of block.paragraphs || []) {
      for (const line of para.lines || []) {
        const words = (line.words || []).filter((w) => w.text && w.text.trim()).sort((a, b) => a.bbox.x0 - b.bbox.x0);
        if (!words.length) continue;
        const heights = words.map((w) => w.bbox.y1 - w.bbox.y0).sort((a, b) => a - b);
        const h = Math.max(heights[Math.floor(heights.length / 2)], 1);
        const cells = [];
        let last = null;
        for (const w of words) {
          if (last && w.bbox.x0 - last.bbox.x1 <= h * 0.9) {
            cells[cells.length - 1] += ' ' + w.text.trim();
          } else {
            cells.push(w.text.trim());
          }
          last = w;
        }
        rows.push(cells);
      }
    }
  }
  return rows;
}

// Renders one PDF page (a pdf.js page object) that has no text layer and
// recognises it. Returns rows of cells.
export async function ocrPdfPage(page) {
  const viewport = page.getViewport({ scale: RENDER_SCALE });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  return recognizeRows(canvas.toBuffer('image/png'));
}

export async function ocrImageFile(buf) {
  const rows = await recognizeRows(buf);
  return rows.map((cells) => ({ page: 1, cells }));
}

// Cached OCR results live beside the upload as <file>.ocr.json and are reused
// as long as the upload has not changed.
export function cachePathFor(filePath) {
  return `${filePath}.ocr.json`;
}

export async function readOcrCache(filePath, size) {
  try {
    const cached = JSON.parse(await fs.readFile(cachePathFor(filePath), 'utf8'));
    if (cached.version === CACHE_VERSION && cached.size === size) return cached.lines;
  } catch {
    /* no cache yet */
  }
  return null;
}

export async function writeOcrCache(filePath, size, lines) {
  await fs.writeFile(cachePathFor(filePath), JSON.stringify({ version: CACHE_VERSION, size, lines }), 'utf8');
}
