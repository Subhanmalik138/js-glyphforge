'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseFont, buildSyntheticFont, FontError } = require('../src');

test('builder output parses back with expected metadata', () => {
  const font = parseFont(buildSyntheticFont());
  assert.equal(font.names.family, 'GlyphForge Demo');
  assert.equal(font.names.subfamily, 'Regular');
  assert.equal(font.names.fullName, 'GlyphForge Demo Regular');
  assert.equal(font.names.postScriptName, 'GlyphForgeDemo-Regular');
  assert.equal(font.names.version, 'Version 1.000');
  assert.equal(font.names.designer, 'GlyphForge Contributors');
  assert.equal(font.unitsPerEm, 1000);
  assert.equal(font.numGlyphs, 6);
  assert.equal(font.flavor, 'truetype');
  assert.equal(font.ascender, 900);
  assert.equal(font.descender, -200);
});

test('builder is deterministic', () => {
  assert.deepEqual(buildSyntheticFont(), buildSyntheticFont());
  assert.deepEqual(buildSyntheticFont({ cmapFormat: 12 }), buildSyntheticFont({ cmapFormat: 12 }));
});

test('all table checksums and the whole-font checksum verify', () => {
  const font = parseFont(buildSyntheticFont());
  assert.ok(font.tableChecksums.every((c) => c.ok));
  assert.equal(font.wholeFontChecksumOk, true);
});

test('head dates decode from the Mac epoch', () => {
  const font = parseFont(buildSyntheticFont());
  assert.equal(font.head.created.toISOString(), '2024-01-01T00:00:00.000Z');
  assert.equal(font.head.modified.toISOString(), '2024-01-01T00:00:00.000Z');
  assert.equal(font.head.indexToLocFormat, 0);
  assert.equal(font.head.macStyle, 0);
});

test('name table decodes both UTF-16BE and Mac latin1 records', () => {
  const font = parseFont(buildSyntheticFont());
  const macFamily = font.name.records.find((r) => r.platformId === 1 && r.nameId === 1);
  assert.equal(macFamily.value, 'GlyphForge Demo');
  const winFamily = font.name.records.find((r) => r.platformId === 3 && r.nameId === 1);
  assert.equal(winFamily.value, 'GlyphForge Demo');
});

test('OS/2 metrics parse, including cap height', () => {
  const font = parseFont(buildSyntheticFont());
  assert.equal(font.os2.weightClass, 400);
  assert.equal(font.os2.widthClass, 5);
  assert.equal(font.os2.fsType, 0);
  assert.equal(font.os2.typoAscender, 900);
  assert.equal(font.os2.capHeight, 700);
  assert.equal(font.os2.xHeight, 500);
});

test('post format 2.0 custom glyph names', () => {
  const font = parseFont(buildSyntheticFont());
  assert.equal(font.post.format, 2);
  assert.equal(font.glyphName(0), '.notdef');
  assert.equal(font.glyphName(2), 'A');
  assert.equal(font.glyphName(4), 'Adieresis');
});

test('post format 3.0 carries no names', () => {
  const font = parseFont(buildSyntheticFont({ postFormat: 3 }));
  assert.equal(font.post.format, 3);
  assert.equal(font.glyphName(2), null);
});

test('kern pairs look up in both directions', () => {
  const font = parseFont(buildSyntheticFont());
  assert.equal(font.kern(2, 3), -40); // A O
  assert.equal(font.kern(3, 2), -30); // O A
  assert.equal(font.kern(2, 2), 0);
});

test('hmtx trailing-lsb glyphs share the last advance width', () => {
  const font = parseFont(buildSyntheticFont({ numberOfHMetrics: 4 }));
  assert.equal(font.metrics(3).advanceWidth, 520);
  assert.equal(font.metrics(4).advanceWidth, 520); // shares O's advance
  assert.equal(font.metrics(5).advanceWidth, 520);
  assert.equal(font.metrics(5).leftSideBearing, 0);
});

test('long loca format parses the same outlines', () => {
  const font = parseFont(buildSyntheticFont({ indexToLocFormat: 1 }));
  assert.equal(font.head.indexToLocFormat, 1);
  assert.equal(font.outline(2).contours.length, 2);
});

test('corrupting a table byte breaks its checksum and validation', () => {
  const buffer = Buffer.from(buildSyntheticFont());
  const font = parseFont(buffer);
  const glyf = font.tables.get('glyf');
  buffer[glyf.offset + 12] ^= 0xff;
  const corrupted = parseFont(buffer);
  assert.equal(corrupted.tableChecksums.find((c) => c.tag === 'glyf').ok, false);
  assert.equal(corrupted.wholeFontChecksumOk, false);
  const report = corrupted.validate();
  assert.equal(report.valid, false);
  assert.ok(report.errors.some((e) => e.includes("table 'glyf' checksum mismatch")));
});

test('truncated and bad-magic inputs raise FontError with an offset', () => {
  assert.throws(() => parseFont(Buffer.alloc(0)), FontError);
  assert.throws(
    () => parseFont(buildSyntheticFont().subarray(0, 20)),
    (err) => err instanceof FontError && typeof err.offset === 'number',
  );
  assert.throws(
    () => parseFont(Buffer.from('XXXX' + '\0'.repeat(64), 'latin1')),
    /bad sfnt magic/,
  );
  const half = buildSyntheticFont();
  assert.throws(() => parseFont(half.subarray(0, Math.floor(half.length / 2))), FontError);
});

test('synthetic font passes structural validation cleanly', () => {
  const report = parseFont(buildSyntheticFont()).validate();
  assert.deepEqual(report, { valid: true, errors: [], warnings: [] });
});
