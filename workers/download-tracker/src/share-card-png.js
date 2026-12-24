/**
 * 1200×630 PNG share cards for a record.
 * Draws the stored title, and a Truth Formula score only when the caller
 * already resolved one from the published review. Does not score the text.
 * Author: Aziel Eliab.
 */
import { deflateSync } from "node:zlib";
import { GLYPHS, GLYPH_H } from "./share-glyphs.js";

export const CARD_W = 1200;
export const CARD_H = 630;

const PAPER = [246, 241, 230];
const INK = [18, 18, 18];
const GOLD = [140, 106, 47];
const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), 8 + data.length);
  return out;
}

function encodePng(rgb, width, height) {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const at = (stride + 1) * y;
    raw[at] = 0;
    rgb.copy(raw, at + 1, y * stride, y * stride + stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    SIG,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 6 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function fill(rgb, color) {
  const r = color[0];
  const g = color[1];
  const b = color[2];
  for (let i = 0; i < rgb.length; i += 3) {
    rgb[i] = r;
    rgb[i + 1] = g;
    rgb[i + 2] = b;
  }
}

function fillRect(rgb, x, y, w, h, color) {
  const x0 = Math.max(0, x);
  const y0 = Math.max(0, y);
  const x1 = Math.min(CARD_W, x + w);
  const y1 = Math.min(CARD_H, y + h);
  for (let py = y0; py < y1; py++) {
    let i = (py * CARD_W + x0) * 3;
    for (let px = x0; px < x1; px++) {
      rgb[i] = color[0];
      rgb[i + 1] = color[1];
      rgb[i + 2] = color[2];
      i += 3;
    }
  }
}

function bitOn(row, x) {
  if (x < 0 || x > 31) return false;
  return Math.floor(row / 2 ** (31 - x)) % 2 === 1;
}

function advance(ch, scale) {
  const g = GLYPHS[ch];
  if (!g) return 0;
  return g[0] * scale + Math.max(1, Math.floor(scale / 3));
}

function blit(rgb, ch, dx, dy, scale, color) {
  const g = GLYPHS[ch];
  if (!g) return advance(ch, scale);
  const gw = g[0];
  for (let y = 0; y < GLYPH_H; y++) {
    const row = g[y + 1];
    if (!row) continue;
    for (let x = 0; x < gw; x++) {
      if (!bitOn(row, x)) continue;
      for (let sy = 0; sy < scale; sy++) {
        const py = dy + y * scale + sy;
        if (py < 0 || py >= CARD_H) continue;
        for (let sx = 0; sx < scale; sx++) {
          const px = dx + x * scale + sx;
          if (px < 0 || px >= CARD_W) continue;
          const i = (py * CARD_W + px) * 3;
          rgb[i] = color[0];
          rgb[i + 1] = color[1];
          rgb[i + 2] = color[2];
        }
      }
    }
  }
  return advance(ch, scale);
}

function drawText(rgb, text, x, y, scale, color) {
  let cursor = x;
  for (const ch of String(text || "")) {
    cursor += blit(rgb, ch, cursor, y, scale, color);
  }
  return y + GLYPH_H * scale;
}

export function shareTextWidth(text, scale) {
  let w = 0;
  for (const ch of String(text || "")) w += advance(ch, scale);
  return w;
}

/** Keep glyphs the atlas can draw. Unknown marks are dropped, not replaced with a guess. */
export function shareCardText(text) {
  const raw = String(text || "").replace(/\s+/g, " ").trim();
  let out = "";
  for (const ch of raw) {
    if (GLYPHS[ch]) out += ch;
  }
  return out.trim();
}

function wrap(text, scale, maxWidth) {
  const words = shareCardText(text).split(" ").filter(Boolean);
  const lines = [];
  let cur = "";
  for (const word of words) {
    const trial = cur ? cur + " " + word : word;
    if (shareTextWidth(trial, scale) <= maxWidth) cur = trial;
    else {
      if (cur) lines.push(cur);
      cur = word;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/**
 * @param {{ title?: string, score?: number|null, scoreText?: string }} opts
 * scoreText is the already-formatted published score. Omit it to draw no score.
 */
export function renderRecordSharePng({ title, scoreText } = {}) {
  const rgb = Buffer.alloc(CARD_W * CARD_H * 3);
  fill(rgb, PAPER);
  fillRect(rgb, 0, 0, 16, CARD_H, INK);
  fillRect(rgb, 16, 0, 8, CARD_H, GOLD);
  const x = 64;
  const maxW = CARD_W - x - 48;
  let y = 72;
  y = drawText(rgb, "AZIEL CORPUS LIBRARY", x, y, 1, INK) + 18;
  fillRect(rgb, x, y, 96, 6, GOLD);
  y += 28;
  const shown = scoreText ? String(scoreText) : "";
  if (shown) {
    y = drawText(rgb, "TRUTH FORMULA", x, y, 1, INK) + 12;
    y = drawText(rgb, shown, x, y, 4, INK) + 28;
  }
  let scale = 2;
  let lines = wrap(title || "Record", scale, maxW);
  if (shown && lines.length > 2) {
    scale = 1;
    lines = wrap(title || "Record", scale, maxW).slice(0, 3);
  } else {
    lines = lines.slice(0, 4);
  }
  const body = lines.length ? lines : ["Record"];
  for (const line of body) {
    y = drawText(rgb, line, x, y, scale, INK) + 10;
  }
  return encodePng(rgb, CARD_W, CARD_H);
}
