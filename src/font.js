'use strict';

const { FontError } = require('./errors');
const { Reader } = require('./reader');
const {
  parseSfntDirectory,
  verifyTableChecksum,
  fontChecksum,
  MAGIC_CHECKSUM,
} = require('./sfnt');
const tables = require('./tables');
const { parseCmap } = require('./cmap');
const { parseLoca, readGlyph } = require('./glyf');
const { decodeWoff, isWoff, isWoff2 } = require('./woff');
const { validateFont } = require('./validate');

/**
 * Parse a font (TTF, OTF/CFF for metadata, or WOFF) into a Font object.
 * Metadata tables are parsed eagerly; glyph outlines are read on demand.
 */
function parseFont(input) {
  if (!Buffer.isBuffer(input)) throw new TypeError('parseFont expects a Buffer');
  if (isWoff2(input)) {
    throw new FontError('WOFF2 fonts are not supported (Brotli + transformed outlines); convert to WOFF or TTF first', 0);
  }
  const wasWoff = isWoff(input);
  const buffer = wasWoff ? decodeWoff(input) : input;

  const { flavor, sfntVersion, numTables, tables: directory } = parseSfntDirectory(buffer);
  const readerFor = (tag) => {
    const entry = directory.get(tag);
    if (!entry) return null;
    return new Reader(buffer.subarray(entry.offset, entry.offset + entry.length), entry.offset);
  };
  const required = (tag) => {
    const reader = readerFor(tag);
    if (!reader) throw new FontError(`missing required table '${tag}'`);
    return reader;
  };

  const head = tables.parseHead(required('head'));
  const maxp = tables.parseMaxp(required('maxp'));
  const hhea = tables.parseHhea(required('hhea'));
  const numGlyphs = maxp.numGlyphs;
  const metricsList = tables.parseHmtx(required('hmtx'), hhea.numberOfHMetrics, numGlyphs);
  const name = directory.has('name') ? tables.parseName(readerFor('name')) : { names: {}, records: [] };
  const os2 = directory.has('OS/2') ? tables.parseOs2(readerFor('OS/2')) : null;
  const post = directory.has('post') ? tables.parsePost(readerFor('post')) : null;
  const kern = directory.has('kern') ? tables.parseKern(readerFor('kern')) : null;
  const cmap = directory.has('cmap') ? parseCmap(readerFor('cmap')) : null;

  let loca = null;
  let glyfReader = null;
  if (directory.has('loca') && directory.has('glyf')) {
    loca = parseLoca(readerFor('loca'), head.indexToLocFormat, numGlyphs);
    glyfReader = readerFor('glyf');
  }

  const tableChecksums = [...directory.values()]
    .map((entry) => verifyTableChecksum(buffer, entry))
    .sort((a, b) => (a.tag < b.tag ? -1 : 1));

  const font = {
    buffer,
    sourceFormat: wasWoff ? 'woff' : 'sfnt',
    flavor,
    sfntVersion,
    numTables,
    tables: directory,
    tableChecksums,
    wholeFontChecksumOk: fontChecksum(buffer) === MAGIC_CHECKSUM,
    head,
    maxp,
    hhea,
    name,
    names: name.names,
    os2,
    post,
    kernTable: kern,
    cmap,
    loca,
    metricsList,
    unitsPerEm: head.unitsPerEm,
    numGlyphs,
    ascender: hhea.ascender,
    descender: hhea.descender,
    lineGap: hhea.lineGap,

    glyphForCodePoint(codePoint) {
      if (!cmap) throw new FontError('font has no cmap table');
      return cmap.lookup(codePoint);
    },

    codePointsForGlyph(gid, limit) {
      if (!cmap) return [];
      return cmap.reverse(gid, limit);
    },

    coverage() {
      if (!cmap) throw new FontError('font has no cmap table');
      return cmap.coverage();
    },

    metrics(gid) {
      if (!Number.isInteger(gid) || gid < 0 || gid >= numGlyphs) {
        throw new FontError(`glyph ID ${gid} out of range (font has ${numGlyphs} glyphs)`);
      }
      return metricsList[gid];
    },

    glyphName(gid) {
      return post?.glyphNames?.[gid] ?? null;
    },

    kern(leftGid, rightGid) {
      return tables.kernValue(kern, leftGid, rightGid);
    },

    outline(gid) {
      if (flavor === 'cff') {
        throw new FontError('CFF-flavoured font: glyph outlines live in the CFF table, which GlyphForge does not decode');
      }
      if (!loca || !glyfReader) throw new FontError('font has no glyf/loca tables');
      return readGlyph({ glyf: glyfReader, loca, numGlyphs }, gid);
    },

    validate() {
      return validateFont(font);
    },

    /** Plain-object summary for --json output and logging. */
    summary() {
      const coverage = cmap ? cmap.coverage() : null;
      return {
        family: name.names.family ?? null,
        subfamily: name.names.subfamily ?? null,
        fullName: name.names.fullName ?? null,
        postScriptName: name.names.postScriptName ?? null,
        version: name.names.version ?? null,
        designer: name.names.designer ?? null,
        flavor,
        sourceFormat: font.sourceFormat,
        unitsPerEm: head.unitsPerEm,
        numGlyphs,
        numTables,
        ascender: hhea.ascender,
        descender: hhea.descender,
        lineGap: hhea.lineGap,
        weightClass: os2?.weightClass ?? null,
        widthClass: os2?.widthClass ?? null,
        capHeight: os2?.capHeight ?? null,
        cmap: cmap
          ? {
              platformId: cmap.platformId,
              encodingId: cmap.encodingId,
              format: cmap.format,
              mappedCodePoints: coverage.mapped,
              minCodePoint: coverage.min,
              maxCodePoint: coverage.max,
            }
          : null,
        checksumsOk: tableChecksums.every((c) => c.ok),
        wholeFontChecksumOk: font.wholeFontChecksumOk,
      };
    },
  };
  return font;
}

module.exports = { parseFont };
