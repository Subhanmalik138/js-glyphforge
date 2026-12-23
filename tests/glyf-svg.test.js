'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseFont, buildSyntheticFont, renderText, renderGlyph, contourToPath, escapeXml } = require('../src');
const { encodeSimpleGlyph, encodeCompositeGlyph } = require('../src/builder');
const { readGlyph } = require('../src/glyf');
const { Reader } = require('../src/reader');

const font = () => parseFont(buildSyntheticFont());

test('simple glyph A: two contours with exact points', () => {
  const outline = font().outline(2);
  assert.equal(outline.composite, false);
  assert.equal(outline.contours.length, 2);
  assert.deepEqual(outline.contours[0][1], { x: 250, y: 700, onCurve: true });
  assert.deepEqual(outline.bbox, { xMin: 0, yMin: 0, xMax: 500, yMax: 700 });
});

test('O glyph carries off-curve control points', () => {
  const outline = font().outline(3);
  assert.equal(outline.contours.length, 2);
  assert.equal(outline.contours[0].filter((p) => !p.onCurve).length, 4);
  assert.deepEqual(outline.contours[0][1], { x: 480, y: 700, onCurve: false });
});

test('space is an empty glyph, .notdef is a box', () => {
  const f = font();
  assert.equal(f.outline(1).empty, true);
  assert.deepEqual(f.outline(1).contours, []);
  assert.equal(f.outline(0).contours[0].length, 4);
});

test('composite Ä resolves A plus two translated dots', () => {
  const outline = font().outline(4);
  assert.equal(outline.composite, true);
  assert.equal(outline.components.length, 3);
  assert.equal(outline.contours.length, 4); // A outer+counter, two dots
  const firstDot = outline.contours[2];
  assert.deepEqual(firstDot[0], { x: 110, y: 780, onCurve: true });
  assert.deepEqual(firstDot[2], { x: 180, y: 850, onCurve: true });
  assert.deepEqual(outline.bbox, { xMin: 0, yMin: 0, xMax: 500, yMax: 850 });
});

function glyphContext(glyphBuffers) {
  const glyf = Buffer.concat(glyphBuffers);
  const loca = [0];
  for (const b of glyphBuffers) loca.push(loca[loca.length - 1] + b.length);
  return { glyf: new Reader(glyf), loca, numGlyphs: glyphBuffers.length };
}

const square = () => encodeSimpleGlyph([[
  { x: 0, y: 0, onCurve: true },
  { x: 100, y: 0, onCurve: true },
  { x: 100, y: 100, onCurve: true },
  { x: 0, y: 100, onCurve: true },
]]);

test('composite uniform and per-axis scales transform points', () => {
  const bbox = { xMin: 0, yMin: 0, xMax: 200, yMax: 200 };
  const uniform = encodeCompositeGlyph([{ gid: 0, dx: 10, dy: 20, scale: 0.5 }], bbox);
  const xy = encodeCompositeGlyph([{ gid: 0, dx: 0, dy: 0, scale: [1.5, 0.5] }], bbox);
  const ctx = glyphContext([square(), uniform, xy]);
  assert.deepEqual(readGlyph(ctx, 1).contours[0][2], { x: 60, y: 70, onCurve: true });
  assert.deepEqual(readGlyph(ctx, 2).contours[0][2], { x: 150, y: 50, onCurve: true });
});

test('composite cycle is rejected', () => {
  const selfish = encodeCompositeGlyph(
    [{ gid: 0, dx: 0, dy: 0 }],
    { xMin: 0, yMin: 0, xMax: 10, yMax: 10 },
  );
  const ctx = glyphContext([selfish]);
  assert.throws(() => readGlyph(ctx, 0), /cycle/);
});

test('point-matching composite arguments raise a clear error', () => {
  const buffer = Buffer.alloc(18);
  buffer.writeInt16BE(-1, 0); // composite
  buffer.writeUInt16BE(0x0001, 10); // word args, but NOT xy
  buffer.writeUInt16BE(1, 12);
  buffer.writeInt16BE(0, 14);
  buffer.writeInt16BE(1, 16);
  const ctx = glyphContext([buffer, square()]);
  assert.throws(() => readGlyph(ctx, 0), /point-matching/);
});

test('out-of-range glyph IDs are rejected', () => {
  assert.throws(() => font().outline(99), /out of range/);
  assert.throws(() => font().metrics(-1), /out of range/);
});

test('SVG: consecutive off-curve points imply a midpoint on-curve point', () => {
  const contour = [
    { x: 0, y: 0, onCurve: true },
    { x: 50, y: 100, onCurve: false },
    { x: 150, y: 100, onCurve: false },
    { x: 200, y: 0, onCurve: true },
  ];
  assert.equal(contourToPath(contour), 'M0 0Q50 100 100 100Q150 100 200 0Z');
});

test('SVG: contour starting off-curve starts from the last on-curve point', () => {
  const contour = [
    { x: 50, y: 100, onCurve: false },
    { x: 100, y: 0, onCurve: true },
    { x: 0, y: 0, onCurve: true },
  ];
  assert.equal(contourToPath(contour), 'M0 0Q50 100 100 0Z');
});

test('SVG: contour with off-curve start and end uses the implied midpoint', () => {
  const contour = [
    { x: 0, y: 100, onCurve: false },
    { x: 100, y: 0, onCurve: true },
    { x: 0, y: -100, onCurve: false },
  ];
  assert.equal(contourToPath(contour), 'M0 0Q0 100 100 0Q0 -100 0 0Z');
});

test('renderText applies advances, kerning, scale and y-flip', () => {
  const svg = renderText(font(), 'AO', { fontSize: 1000 });
  // width = 560 + 520 - 40 (kern) = 1040; height = 900 - (-200) = 1100
  assert.ok(svg.includes('viewBox="0 0 1040 1100"'));
  assert.ok(svg.includes('<title>AO</title>'));
  // A apex (250, 700) -> (250, 900-700=200)
  assert.ok(svg.includes('M0 900L250 200L500 900'));
});

test('renderText escapes XML in the title', () => {
  const svg = renderText(font(), 'A<&', { fontSize: 100 });
  assert.ok(svg.includes('<title>A&lt;&amp;</title>'));
  assert.equal(escapeXml('<a href="x">'), '&lt;a href=&quot;x&quot;&gt;');
});

test('renderGlyph produces a standalone SVG document', () => {
  const svg = renderGlyph(font(), 3, { fontSize: 200 });
  assert.ok(svg.startsWith('<svg '));
  assert.ok(svg.includes('<title>glyph 3</title>'));
  assert.ok(svg.includes('Q')); // quadratic curves survive
});
