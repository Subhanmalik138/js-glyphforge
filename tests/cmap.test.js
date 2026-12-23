'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseFont, buildSyntheticFont } = require('../src');
const { parseCmap } = require('../src/cmap');
const { Reader } = require('../src/reader');

test('cmap format 4 maps the synthetic code points', () => {
  const font = parseFont(buildSyntheticFont());
  assert.equal(font.cmap.format, 4);
  assert.equal(font.glyphForCodePoint(0x20), 1);
  assert.equal(font.glyphForCodePoint(0x2e), 5);
  assert.equal(font.glyphForCodePoint(0x41), 2);
  assert.equal(font.glyphForCodePoint(0x4f), 3);
  assert.equal(font.glyphForCodePoint(0xc4), 4);
});

test('unmapped code points and the sentinel map to .notdef', () => {
  const font = parseFont(buildSyntheticFont());
  assert.equal(font.glyphForCodePoint(0x42), 0); // B not in the font
  assert.equal(font.glyphForCodePoint(0xffff), 0);
  assert.equal(font.glyphForCodePoint(0x1f600), 0); // BMP-only format 4
});

test('cmap format 12 maps supplementary-plane code points', () => {
  const font = parseFont(buildSyntheticFont({ cmapFormat: 12 }));
  assert.equal(font.cmap.format, 12);
  assert.equal(font.cmap.platformId, 3);
  assert.equal(font.cmap.encodingId, 10);
  assert.equal(font.glyphForCodePoint(0x41), 2);
  assert.equal(font.glyphForCodePoint(0x1f600), 3);
  assert.deepEqual(font.codePointsForGlyph(3), [0x4f, 0x1f600]);
});

test('reverse lookup and coverage stats (format 4)', () => {
  const font = parseFont(buildSyntheticFont());
  assert.deepEqual(font.codePointsForGlyph(2), [0x41]);
  assert.deepEqual(font.codePointsForGlyph(0), []);
  const coverage = font.coverage();
  assert.equal(coverage.mapped, 5);
  assert.equal(coverage.min, 0x20);
  assert.equal(coverage.max, 0xc4);
  assert.ok(coverage.ranges.some(([a, b]) => a === 0x41 && b === 0x41));
});

test('coverage stats (format 12) count groups exactly', () => {
  const font = parseFont(buildSyntheticFont({ cmapFormat: 12 }));
  const coverage = font.coverage();
  assert.equal(coverage.mapped, 6);
  assert.equal(coverage.max, 0x1f600);
});

function cmapBuffer(subtable, platformId = 3, encodingId = 1) {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(1, 2);
  header.writeUInt16BE(platformId, 4);
  header.writeUInt16BE(encodingId, 6);
  header.writeUInt32BE(12, 8);
  return Buffer.concat([header, subtable]);
}

test('cmap format 6 trimmed array', () => {
  const sub = Buffer.alloc(10 + 3 * 2);
  sub.writeUInt16BE(6, 0);
  sub.writeUInt16BE(sub.length, 2);
  sub.writeUInt16BE(0, 4);
  sub.writeUInt16BE(65, 6); // firstCode 'A'
  sub.writeUInt16BE(3, 8); // entryCount
  sub.writeUInt16BE(10, 10);
  sub.writeUInt16BE(0, 12);
  sub.writeUInt16BE(12, 14);
  const cmap = parseCmap(new Reader(cmapBuffer(sub)));
  assert.equal(cmap.format, 6);
  assert.equal(cmap.lookup(65), 10);
  assert.equal(cmap.lookup(66), 0);
  assert.equal(cmap.lookup(67), 12);
  assert.equal(cmap.lookup(64), 0);
  assert.deepEqual(cmap.reverse(12), [67]);
  assert.equal(cmap.coverage().mapped, 2);
});

test('cmap format 0 byte table', () => {
  const sub = Buffer.alloc(6 + 256);
  sub.writeUInt16BE(0, 0);
  sub.writeUInt16BE(sub.length, 2);
  sub.writeUInt16BE(0, 4);
  sub[6 + 65] = 7;
  const cmap = parseCmap(new Reader(cmapBuffer(sub, 1, 0)));
  assert.equal(cmap.format, 0);
  assert.equal(cmap.lookup(65), 7);
  assert.equal(cmap.lookup(0x100), 0);
});

test('cmap format 4 idRangeOffset glyph array with delta', () => {
  // One real segment A..C plus the sentinel; glyph array [5, 0, 7], delta 1.
  const sub = Buffer.alloc(32 + 3 * 2);
  sub.writeUInt16BE(4, 0);
  sub.writeUInt16BE(sub.length, 2);
  sub.writeUInt16BE(0, 4);
  sub.writeUInt16BE(4, 6); // segCountX2
  sub.writeUInt16BE(4, 8); // searchRange
  sub.writeUInt16BE(1, 10); // entrySelector
  sub.writeUInt16BE(0, 12); // rangeShift
  sub.writeUInt16BE(67, 14); // endCodes
  sub.writeUInt16BE(0xffff, 16);
  sub.writeUInt16BE(0, 18); // reservedPad
  sub.writeUInt16BE(65, 20); // startCodes
  sub.writeUInt16BE(0xffff, 22);
  sub.writeInt16BE(1, 24); // idDeltas
  sub.writeInt16BE(1, 26);
  sub.writeUInt16BE(4, 28); // idRangeOffset: glyph array at 32, this word at 28
  sub.writeUInt16BE(0, 30);
  sub.writeUInt16BE(5, 32);
  sub.writeUInt16BE(0, 34);
  sub.writeUInt16BE(7, 36);
  const cmap = parseCmap(new Reader(cmapBuffer(sub)));
  assert.equal(cmap.lookup(65), 6); // (5 + delta) & 0xffff
  assert.equal(cmap.lookup(66), 0); // explicit 0 stays .notdef
  assert.equal(cmap.lookup(67), 8);
  assert.equal(cmap.maxGlyphId(), 8);
});

test('best subtable wins over weaker formats', () => {
  // Format 6 (platform 3/1) listed first, format 4 (platform 0) second:
  // the Unicode format 4 must still be chosen.
  const fmt6 = Buffer.alloc(10);
  fmt6.writeUInt16BE(6, 0);
  fmt6.writeUInt16BE(10, 2);
  fmt6.writeUInt16BE(65, 6);
  fmt6.writeUInt16BE(0, 8);
  const fmt4 = Buffer.alloc(24); // sentinel-only segment
  fmt4.writeUInt16BE(4, 0);
  fmt4.writeUInt16BE(24, 2);
  fmt4.writeUInt16BE(2, 6);
  fmt4.writeUInt16BE(0xffff, 14);
  fmt4.writeUInt16BE(0xffff, 18);
  fmt4.writeInt16BE(1, 20);
  const header = Buffer.alloc(4 + 2 * 8);
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(2, 2);
  header.writeUInt16BE(3, 4);
  header.writeUInt16BE(1, 6);
  header.writeUInt32BE(header.length, 8);
  header.writeUInt16BE(0, 12);
  header.writeUInt16BE(3, 14);
  header.writeUInt32BE(header.length + fmt6.length, 16);
  const cmap = parseCmap(new Reader(Buffer.concat([header, fmt6, fmt4])));
  assert.equal(cmap.format, 4);
  assert.equal(cmap.subtables.length, 2);
});
