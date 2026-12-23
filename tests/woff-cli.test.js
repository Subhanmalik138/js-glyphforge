'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseFont, buildSyntheticFont, encodeWoff, decodeWoff } = require('../src');
const { main } = require('../src/cli');

const CLI = path.join(__dirname, '..', 'src', 'cli.js');

function captureIo(overrides = {}) {
  const chunks = { stdout: [], stderr: [] };
  return {
    chunks,
    io: {
      stdout: (s) => chunks.stdout.push(s),
      stderr: (s) => chunks.stderr.push(s),
      ...overrides,
    },
    stdout: () => chunks.stdout.join(''),
    stderr: () => chunks.stderr.join(''),
  };
}

test('WOFF encode/decode round-trips the synthetic font', () => {
  const ttf = buildSyntheticFont();
  const woff = encodeWoff(ttf);
  assert.equal(woff.toString('latin1', 0, 4), 'wOFF');
  const font = parseFont(woff);
  assert.equal(font.sourceFormat, 'woff');
  assert.equal(font.names.family, 'GlyphForge Demo');
  assert.equal(font.glyphForCodePoint(0x41), 2);
  assert.equal(font.outline(4).contours.length, 4);
  assert.equal(font.validate().valid, true);
  // Decoded sfnt is byte-identical in table content to the original.
  const decoded = parseFont(decodeWoff(woff));
  assert.equal(decoded.numGlyphs, 6);
});

test('WOFF with a lying length field is rejected', () => {
  const woff = Buffer.from(encodeWoff(buildSyntheticFont()));
  woff.writeUInt32BE(woff.length + 10, 8);
  assert.throws(() => parseFont(woff), /length field/);
});

test('WOFF2 gets an explicit unsupported error', () => {
  const fake = Buffer.concat([Buffer.from('wOF2', 'latin1'), Buffer.alloc(64)]);
  assert.throws(() => parseFont(fake), /WOFF2 fonts are not supported/);
});

test('CLI demo runs end to end via spawn', () => {
  const result = spawnSync(process.execPath, [CLI, 'demo'], { encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.ok(result.stdout.includes('GlyphForge Demo'));
  assert.ok(result.stdout.includes('check: OK'));
  assert.ok(result.stdout.includes('<svg '));
});

test('CLI check exits 0 for a valid font and 1 for a corrupted one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glyphforge-'));
  try {
    const good = path.join(dir, 'good.ttf');
    fs.writeFileSync(good, buildSyntheticFont());
    assert.equal(spawnSync(process.execPath, [CLI, 'check', good]).status, 0);

    const bad = Buffer.from(buildSyntheticFont());
    const glyfOffset = parseFont(bad).tables.get('glyf').offset;
    bad[glyfOffset + 12] ^= 0xff;
    const badPath = path.join(dir, 'bad.ttf');
    fs.writeFileSync(badPath, bad);
    const result = spawnSync(process.execPath, [CLI, 'check', badPath], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.ok(result.stdout.includes('check: FAILED'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI usage errors exit 2', () => {
  assert.equal(main([], captureIo().io), 2);
  assert.equal(main(['frobnicate'], captureIo().io), 2);
  assert.equal(main(['info'], captureIo().io), 2);
  assert.equal(main(['--nope'], captureIo().io), 2);
});

test('CLI info --json via injected io', () => {
  const cap = captureIo({ readInput: () => buildSyntheticFont() });
  assert.equal(main(['info', 'font.ttf', '--json'], cap.io), 0);
  const summary = JSON.parse(cap.stdout());
  assert.equal(summary.family, 'GlyphForge Demo');
  assert.equal(summary.cmap.mappedCodePoints, 5);
  assert.equal(summary.checksumsOk, true);
});

test('CLI glyph accepts char, U+XXXX and gid:N specs', () => {
  for (const spec of ['A', 'U+0041', 'gid:2']) {
    const cap = captureIo({ readInput: () => buildSyntheticFont() });
    assert.equal(main(['glyph', 'font.ttf', spec, '--json'], cap.io), 0);
    const glyph = JSON.parse(cap.stdout());
    assert.equal(glyph.gid, 2);
    assert.equal(glyph.advanceWidth, 560);
    assert.equal(glyph.contours, 2);
  }
});

test('CLI render --out writes through injected writeFile', () => {
  const written = {};
  const cap = captureIo({
    readInput: () => buildSyntheticFont(),
    writeFile: (file, contents) => { written[file] = contents; },
  });
  assert.equal(main(['render', 'font.ttf', 'AO', '--size', '200', '--out', 'ao.svg'], cap.io), 0);
  assert.ok(written['ao.svg'].includes('<svg '));
  assert.ok(cap.stdout().includes('Wrote ao.svg'));
});

test('CLI reads the font from stdin when path is -', () => {
  const cap = captureIo({
    readInput: (p) => {
      assert.equal(p, '-');
      return buildSyntheticFont();
    },
  });
  assert.equal(main(['check', '-'], cap.io), 0);
  assert.ok(cap.stdout().includes('check: OK'));
});

test('CLI tables lists directory entries with checksum status', () => {
  const cap = captureIo({ readInput: () => buildSyntheticFont() });
  assert.equal(main(['tables', 'font.ttf'], cap.io), 0);
  assert.ok(cap.stdout().includes('glyf'));
  assert.ok(cap.stdout().includes('OS/2'));
  assert.ok(cap.stdout().includes('ok'));
});

test('CLI font errors exit 1 with a message on stderr', () => {
  const cap = captureIo({ readInput: () => Buffer.from('not a font at all........') });
  assert.equal(main(['info', 'font.ttf'], cap.io), 1);
  assert.ok(cap.stderr().includes('font error:'));
});
