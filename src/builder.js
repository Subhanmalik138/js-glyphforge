'use strict';

const { tableChecksum, searchParams, MAGIC_CHECKSUM } = require('./sfnt');

/**
 * A deterministic synthetic TrueType font, built byte by byte. It exists so
 * the demo and the test suite can exercise the whole pipeline — cmap
 * formats 4 and 12, composite glyphs, kerning, checksums, WOFF round-trips
 * — without committing a binary fixture to the repo.
 *
 * Glyphs: 0 .notdef (box), 1 space (empty), 2 A (with counter),
 * 3 O (quadratic curves, with counter), 4 Ä (composite: A + two dots),
 * 5 period (the dot, also a component of Ä).
 */

const UNITS_PER_EM = 1000;
const ASCENDER = 900;
const DESCENDER = -200;

const on = (x, y) => ({ x, y, onCurve: true });
const off = (x, y) => ({ x, y, onCurve: false });

const GLYPHS = [
  {
    name: '.notdef', advanceWidth: 500, leftSideBearing: 50,
    contours: [[on(50, 0), on(450, 0), on(450, 700), on(50, 700)]],
  },
  { name: 'space', advanceWidth: 250, leftSideBearing: 0, contours: [] },
  {
    name: 'A', advanceWidth: 560, leftSideBearing: 0,
    contours: [
      [on(0, 0), on(250, 700), on(500, 0), on(380, 0), on(330, 200), on(170, 200), on(120, 0)],
      [on(205, 320), on(295, 320), on(250, 520)],
    ],
  },
  {
    name: 'O', advanceWidth: 520, leftSideBearing: 20,
    contours: [
      [on(250, 700), off(480, 700), on(480, 350), off(480, 0),
       on(250, 0), off(20, 0), on(20, 350), off(20, 700)],
      [on(250, 580), off(140, 580), on(140, 350), off(140, 120),
       on(250, 120), off(360, 120), on(360, 350), off(360, 580)],
    ],
  },
  {
    name: 'Adieresis', advanceWidth: 560, leftSideBearing: 0,
    components: [
      { gid: 2, dx: 0, dy: 0 },
      { gid: 5, dx: 110, dy: 780 },
      { gid: 5, dx: 320, dy: 780 },
    ],
    bbox: { xMin: 0, yMin: 0, xMax: 500, yMax: 850 },
  },
  {
    name: 'period', advanceWidth: 200, leftSideBearing: 0,
    contours: [[on(0, 0), on(70, 0), on(70, 70), on(0, 70)]],
  },
];

const CODE_POINTS = [
  [0x20, 1], // space
  [0x2e, 5], // .
  [0x41, 2], // A
  [0x4f, 3], // O
  [0xc4, 4], // Ä
];
const SUPPLEMENTARY = [0x1f600, 3]; // 😀 -> O, format 12 only

const KERN_PAIRS = [
  [2, 3, -40], // A O
  [3, 2, -30], // O A
  [4, 3, -40], // Ä O
];

/** Tiny big-endian byte builder. */
class Bin {
  constructor() { this.chunks = []; this.length = 0; }
  push(buffer) { this.chunks.push(buffer); this.length += buffer.length; return this; }
  u8(v) { const b = Buffer.alloc(1); b.writeUInt8(v); return this.push(b); }
  i8(v) { const b = Buffer.alloc(1); b.writeInt8(v); return this.push(b); }
  u16(v) { const b = Buffer.alloc(2); b.writeUInt16BE(v & 0xffff); return this.push(b); }
  i16(v) { const b = Buffer.alloc(2); b.writeInt16BE(v); return this.push(b); }
  u32(v) { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); return this.push(b); }
  i32(v) { const b = Buffer.alloc(4); b.writeInt32BE(v); return this.push(b); }
  i64(v) { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(v)); return this.push(b); }
  tag(s) { return this.push(Buffer.from(s, 'latin1')); }
  bytes(b) { return this.push(Buffer.from(b)); }
  zeros(n) { return this.push(Buffer.alloc(n)); }
  pad4() { const pad = (4 - (this.length % 4)) % 4; if (pad) this.zeros(pad); return this; }
  build() { return Buffer.concat(this.chunks, this.length); }
}

function contoursBbox(contours) {
  let bbox = null;
  for (const contour of contours) {
    for (const p of contour) {
      if (!bbox) bbox = { xMin: p.x, yMin: p.y, xMax: p.x, yMax: p.y };
      else {
        bbox.xMin = Math.min(bbox.xMin, p.x);
        bbox.yMin = Math.min(bbox.yMin, p.y);
        bbox.xMax = Math.max(bbox.xMax, p.x);
        bbox.yMax = Math.max(bbox.yMax, p.y);
      }
    }
  }
  return bbox ?? { xMin: 0, yMin: 0, xMax: 0, yMax: 0 };
}

function encodeSimpleGlyph(contours) {
  const bbox = contoursBbox(contours);
  const bin = new Bin();
  bin.i16(contours.length).i16(bbox.xMin).i16(bbox.yMin).i16(bbox.xMax).i16(bbox.yMax);
  let count = 0;
  for (const contour of contours) {
    count += contour.length;
    bin.u16(count - 1);
  }
  bin.u16(0); // no hinting instructions
  const points = contours.flat();
  const flags = [];
  const xBytes = new Bin();
  const yBytes = new Bin();
  let prevX = 0;
  let prevY = 0;
  for (const p of points) {
    let flag = p.onCurve ? 0x01 : 0x00;
    const dx = p.x - prevX;
    const dy = p.y - prevY;
    prevX = p.x;
    prevY = p.y;
    if (dx === 0) flag |= 0x10;
    else if (dx > 0 && dx <= 255) { flag |= 0x02 | 0x10; xBytes.u8(dx); }
    else if (dx < 0 && dx >= -255) { flag |= 0x02; xBytes.u8(-dx); }
    else xBytes.i16(dx);
    if (dy === 0) flag |= 0x20;
    else if (dy > 0 && dy <= 255) { flag |= 0x04 | 0x20; yBytes.u8(dy); }
    else if (dy < 0 && dy >= -255) { flag |= 0x04; yBytes.u8(-dy); }
    else yBytes.i16(dy);
    flags.push(flag);
  }
  // Run-length encode identical consecutive flags.
  for (let i = 0; i < flags.length;) {
    let run = 1;
    while (i + run < flags.length && flags[i + run] === flags[i] && run < 256) run++;
    if (run > 1) bin.u8(flags[i] | 0x08).u8(run - 1);
    else bin.u8(flags[i]);
    i += run;
  }
  bin.bytes(xBytes.build()).bytes(yBytes.build());
  return bin.build();
}

function f2dot14(bin, value) {
  // F2DOT14 range is [-2, 2): clamp instead of overflowing the int16.
  const clamped = Math.max(-2, Math.min(2 - 1 / 16384, value));
  return bin.i16(Math.round(clamped * 16384));
}

function encodeCompositeGlyph(components, bbox) {
  const bin = new Bin();
  bin.i16(-1).i16(bbox.xMin).i16(bbox.yMin).i16(bbox.xMax).i16(bbox.yMax);
  components.forEach((component, i) => {
    let flags = 0x0002; // ARGS_ARE_XY
    const words = component.dx < -128 || component.dx > 127 ||
      component.dy < -128 || component.dy > 127;
    if (words) flags |= 0x0001;
    if (i + 1 < components.length) flags |= 0x0020; // MORE_COMPONENTS
    if (Array.isArray(component.scale) && component.scale.length === 4) flags |= 0x0080;
    else if (Array.isArray(component.scale)) flags |= 0x0040;
    else if (component.scale !== undefined) flags |= 0x0008;
    bin.u16(flags).u16(component.gid);
    if (words) bin.i16(component.dx).i16(component.dy);
    else bin.i8(component.dx).i8(component.dy);
    if (Array.isArray(component.scale)) component.scale.forEach((s) => f2dot14(bin, s));
    else if (component.scale !== undefined) f2dot14(bin, component.scale);
  });
  return bin.build();
}

function buildHead(indexToLocFormat) {
  const bin = new Bin();
  const macSeconds = 1704067200 + 2082844800; // 2024-01-01T00:00:00Z
  bin.u32(0x00010000) // version
    .u32(0x00010000) // fontRevision
    .u32(0) // checksumAdjustment (filled in after assembly)
    .u32(0x5f0f3cf5) // magicNumber
    .u16(0) // flags
    .u16(UNITS_PER_EM)
    .i64(macSeconds) // created
    .i64(macSeconds) // modified
    .i16(0).i16(0).i16(500).i16(850) // global bbox
    .u16(0) // macStyle
    .u16(8) // lowestRecPPEM
    .i16(2) // fontDirectionHint
    .i16(indexToLocFormat)
    .i16(0); // glyphDataFormat
  return bin.build();
}

function buildMaxp() {
  const bin = new Bin();
  bin.u32(0x00010000).u16(GLYPHS.length)
    .u16(16).u16(2) // maxPoints, maxContours
    .u16(18).u16(4) // maxCompositePoints, maxCompositeContours
    .u16(2) // maxZones
    .u16(0).u16(0).u16(0).u16(0).u16(0).u16(0) // twilight/storage/function/instruction/stack/instrSize
    .u16(3).u16(1); // maxComponentElements, maxComponentDepth
  return bin.build();
}

function buildHhea(numberOfHMetrics) {
  const bin = new Bin();
  bin.u32(0x00010000)
    .i16(ASCENDER).i16(DESCENDER).i16(100)
    .u16(560) // advanceWidthMax
    .i16(0).i16(0).i16(500) // minLSB, minRSB, xMaxExtent
    .i16(1).i16(0).i16(0) // caret slope rise/run, caretOffset
    .i16(0).i16(0).i16(0).i16(0) // reserved
    .i16(0) // metricDataFormat
    .u16(numberOfHMetrics);
  return bin.build();
}

function buildHmtx(numberOfHMetrics) {
  const bin = new Bin();
  GLYPHS.forEach((glyph, gid) => {
    if (gid < numberOfHMetrics) bin.u16(glyph.advanceWidth).i16(glyph.leftSideBearing);
    else bin.i16(glyph.leftSideBearing);
  });
  return bin.build();
}

function buildName() {
  const entries = [
    [1, 'GlyphForge Demo'],
    [2, 'Regular'],
    [3, 'GlyphForge:GlyphForgeDemo-Regular:2024'],
    [4, 'GlyphForge Demo Regular'],
    [5, 'Version 1.000'],
    [6, 'GlyphForgeDemo-Regular'],
    [8, 'GlyphForge Project'],
    [9, 'GlyphForge Contributors'],
    [16, 'GlyphForge Demo'],
    [17, 'Regular'],
  ];
  const records = [];
  const storage = new Bin();
  for (const [nameId, value] of entries) {
    const utf16 = Buffer.alloc(value.length * 2);
    for (let i = 0; i < value.length; i++) utf16.writeUInt16BE(value.charCodeAt(i), i * 2);
    records.push({ platformId: 3, encodingId: 1, languageId: 0x0409, nameId, data: utf16 });
  }
  for (const [nameId, value] of entries.filter(([id]) => [1, 4, 6].includes(id))) {
    records.push({
      platformId: 1, encodingId: 0, languageId: 0, nameId,
      data: Buffer.from(value, 'latin1'),
    });
  }
  const header = new Bin();
  header.u16(0).u16(records.length).u16(6 + records.length * 12);
  const directory = new Bin();
  for (const record of records) {
    directory.u16(record.platformId).u16(record.encodingId).u16(record.languageId)
      .u16(record.nameId).u16(record.data.length).u16(storage.length);
    storage.bytes(record.data);
  }
  return Buffer.concat([header.build(), directory.build(), storage.build()]);
}

function buildOs2() {
  const bin = new Bin();
  bin.u16(4) // version
    .i16(420) // xAvgCharWidth
    .u16(400) // usWeightClass
    .u16(5) // usWidthClass
    .u16(0) // fsType (installable embedding)
    .i16(0).i16(0).i16(0).i16(0) // subscript size/offset
    .i16(0).i16(0).i16(0).i16(0) // superscript size/offset
    .i16(50).i16(300) // strikeout size/position
    .i16(0) // sFamilyClass
    .zeros(10) // panose
    .u32(1).u32(0).u32(0).u32(0) // ulUnicodeRange: Basic Latin
    .tag('GLYF') // achVendID
    .u16(0x0040) // fsSelection: REGULAR
    .u16(0x20).u16(0xc4) // first/last char index
    .i16(ASCENDER).i16(DESCENDER).i16(100) // typo metrics
    .u16(900).u16(200) // winAscent / winDescent
    .u32(1).u32(0) // code page ranges
    .i16(500) // sxHeight
    .i16(700) // sCapHeight
    .u16(0).u16(0x20).u16(0); // defaultChar, breakChar, maxContext
  return bin.build();
}

function buildPost(postFormat) {
  const bin = new Bin();
  bin.u32(postFormat === 3 ? 0x00030000 : 0x00020000)
    .i32(0) // italicAngle
    .i16(-100).i16(50) // underline position/thickness
    .u32(0) // isFixedPitch
    .u32(0).u32(0).u32(0).u32(0); // memory fields
  if (postFormat !== 3) {
    bin.u16(GLYPHS.length);
    GLYPHS.forEach((glyph, i) => bin.u16(258 + i));
    for (const glyph of GLYPHS) bin.u8(glyph.name.length).bytes(Buffer.from(glyph.name, 'latin1'));
  }
  return bin.build();
}

function buildKern() {
  const pairs = [...KERN_PAIRS].sort((a, b) => ((a[0] << 16) | a[1]) - ((b[0] << 16) | b[1]));
  const n = pairs.length;
  const maxPower = Math.floor(Math.log2(Math.max(1, n)));
  const bin = new Bin();
  bin.u16(0).u16(1) // version, nTables
    .u16(0) // subtable version
    .u16(14 + n * 6) // subtable length
    .u16(0x0001) // coverage: horizontal, format 0
    .u16(n)
    .u16(6 * 2 ** maxPower) // searchRange
    .u16(maxPower) // entrySelector
    .u16(6 * n - 6 * 2 ** maxPower); // rangeShift
  for (const [left, right, value] of pairs) bin.u16(left).u16(right).i16(value);
  return bin.build();
}

function buildCmap4() {
  const segments = [...CODE_POINTS].sort((a, b) => a[0] - b[0]);
  const segCount = segments.length + 1; // + 0xFFFF sentinel
  const maxPower = Math.floor(Math.log2(segCount));
  const searchRange = 2 * 2 ** maxPower;
  const bin = new Bin();
  bin.u16(0).u16(1) // version, numTables
    .u16(3).u16(1).u32(12) // platform 3, encoding 1, offset
    .u16(4) // format
    .u16(16 + 8 * segCount) // length
    .u16(0) // language
    .u16(segCount * 2)
    .u16(searchRange)
    .u16(maxPower)
    .u16(segCount * 2 - searchRange);
  for (const [cp] of segments) bin.u16(cp); // endCodes
  bin.u16(0xffff).u16(0); // sentinel end + reservedPad
  for (const [cp] of segments) bin.u16(cp); // startCodes
  bin.u16(0xffff);
  for (const [cp, gid] of segments) bin.i16(gid - cp); // idDeltas
  bin.i16(1); // sentinel delta maps 0xFFFF -> 0
  for (let i = 0; i < segCount; i++) bin.u16(0); // idRangeOffsets: use deltas
  return bin.build();
}

function buildCmap12() {
  const groups = [...CODE_POINTS, SUPPLEMENTARY].sort((a, b) => a[0] - b[0]);
  const bin = new Bin();
  bin.u16(0).u16(1)
    .u16(3).u16(10).u32(12) // platform 3, encoding 10
    .u16(12).u16(0) // format, reserved
    .u32(16 + groups.length * 12)
    .u32(0) // language
    .u32(groups.length);
  for (const [cp, gid] of groups) bin.u32(cp).u32(cp).u32(gid);
  return bin.build();
}

function buildGlyfAndLoca(indexToLocFormat) {
  const glyf = new Bin();
  const offsets = [];
  for (const glyph of GLYPHS) {
    offsets.push(glyf.length);
    if (glyph.components) glyf.bytes(encodeCompositeGlyph(glyph.components, glyph.bbox));
    else if (glyph.contours.length > 0) glyf.bytes(encodeSimpleGlyph(glyph.contours));
    glyf.pad4();
  }
  offsets.push(glyf.length);
  const loca = new Bin();
  for (const offset of offsets) {
    if (indexToLocFormat === 0) loca.u16(offset / 2);
    else loca.u32(offset);
  }
  return { glyf: glyf.build(), loca: loca.build() };
}

/**
 * Build the synthetic font.
 * Options: cmapFormat (4 | 12), indexToLocFormat (0 | 1),
 * numberOfHMetrics (default: every glyph), postFormat (2 | 3).
 */
function buildSyntheticFont({
  cmapFormat = 4,
  indexToLocFormat = 0,
  numberOfHMetrics = GLYPHS.length,
  postFormat = 2,
} = {}) {
  const { glyf, loca } = buildGlyfAndLoca(indexToLocFormat);
  const tables = new Map([
    ['OS/2', buildOs2()],
    ['cmap', cmapFormat === 12 ? buildCmap12() : buildCmap4()],
    ['glyf', glyf],
    ['head', buildHead(indexToLocFormat)],
    ['hhea', buildHhea(numberOfHMetrics)],
    ['hmtx', buildHmtx(numberOfHMetrics)],
    ['kern', buildKern()],
    ['loca', loca],
    ['maxp', buildMaxp()],
    ['name', buildName()],
    ['post', buildPost(postFormat)],
  ]);
  const tags = [...tables.keys()].sort();
  const numTables = tags.length;
  const params = searchParams(numTables);

  let cursor = 12 + numTables * 16;
  const layout = tags.map((tag) => {
    const data = tables.get(tag);
    const offset = cursor;
    cursor += Math.ceil(data.length / 4) * 4;
    return { tag, data, offset };
  });

  const out = Buffer.alloc(cursor);
  out.writeUInt32BE(0x00010000, 0);
  out.writeUInt16BE(numTables, 4);
  out.writeUInt16BE(params.searchRange, 6);
  out.writeUInt16BE(params.entrySelector, 8);
  out.writeUInt16BE(params.rangeShift, 10);
  layout.forEach((entry, i) => {
    const at = 12 + i * 16;
    out.write(entry.tag, at, 'latin1');
    out.writeUInt32BE(tableChecksum(entry.data, { zeroChecksumAdjustment: entry.tag === 'head' }), at + 4);
    out.writeUInt32BE(entry.offset, at + 8);
    out.writeUInt32BE(entry.data.length, at + 12);
    entry.data.copy(out, entry.offset);
  });

  // checksumAdjustment makes the whole font sum to the magic constant.
  const adjustment = (MAGIC_CHECKSUM - tableChecksum(out)) >>> 0;
  const headOffset = layout.find((entry) => entry.tag === 'head').offset;
  out.writeUInt32BE(adjustment, headOffset + 8);
  return out;
}

module.exports = {
  buildSyntheticFont,
  encodeSimpleGlyph,
  encodeCompositeGlyph,
  SYNTHETIC_GLYPHS: GLYPHS,
  SYNTHETIC_CODE_POINTS: CODE_POINTS,
  SUPPLEMENTARY_CODE_POINT: SUPPLEMENTARY[0],
};
