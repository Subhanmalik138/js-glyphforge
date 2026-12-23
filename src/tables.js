'use strict';

const { FontError } = require('./errors');

/**
 * Parsers for the metadata tables: head, maxp, hhea, hmtx, name, OS/2,
 * post and kern. Each takes a Reader scoped to that table's bytes.
 */

// Seconds between the Mac epoch (1904-01-01) and the Unix epoch.
const MAC_EPOCH_OFFSET = 2082844800;

function macDate(reader, offset) {
  const seconds = Number(reader.i64(offset));
  if (!Number.isFinite(seconds) || seconds === 0) return null;
  const date = new Date((seconds - MAC_EPOCH_OFFSET) * 1000);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseHead(r) {
  return {
    unitsPerEm: r.u16(18),
    created: macDate(r, 20),
    modified: macDate(r, 28),
    xMin: r.i16(36),
    yMin: r.i16(38),
    xMax: r.i16(40),
    yMax: r.i16(42),
    macStyle: r.u16(44),
    bold: (r.u16(44) & 0x0001) !== 0,
    italic: (r.u16(44) & 0x0002) !== 0,
    lowestRecPPEM: r.u16(46),
    fontDirectionHint: r.i16(48),
    indexToLocFormat: r.i16(50), // 0 = short loca, 1 = long loca
    glyphDataFormat: r.i16(52),
    checksumAdjustment: r.u32(8),
  };
}

function parseMaxp(r) {
  return {
    version: r.fixed(0),
    numGlyphs: r.u16(4),
    // Version 1.0 fields are present in TrueType-flavoured fonts only.
    maxPoints: r.length >= 8 ? r.u16(6) : null,
    maxContours: r.length >= 10 ? r.u16(8) : null,
    maxCompositePoints: r.length >= 12 ? r.u16(10) : null,
    maxCompositeContours: r.length >= 14 ? r.u16(12) : null,
  };
}

function parseHhea(r) {
  return {
    ascender: r.i16(4),
    descender: r.i16(6),
    lineGap: r.i16(8),
    advanceWidthMax: r.u16(10),
    minLeftSideBearing: r.i16(12),
    minRightSideBearing: r.i16(14),
    xMaxExtent: r.i16(16),
    numberOfHMetrics: r.u16(34),
  };
}

/**
 * Horizontal metrics. Glyphs beyond numberOfHMetrics share the last advance
 * width and store only a left side bearing each (the trailing-lsb run) —
 * common in CJK and symbol fonts, easy to get wrong.
 */
function parseHmtx(r, numberOfHMetrics, numGlyphs) {
  if (numberOfHMetrics < 1) throw new FontError('hhea.numberOfHMetrics must be at least 1', r.base + 34);
  const needed = numberOfHMetrics * 4 + Math.max(0, numGlyphs - numberOfHMetrics) * 2;
  if (r.length < needed) {
    throw new FontError(
      `hmtx table too short: need ${needed} bytes for ${numGlyphs} glyphs / ${numberOfHMetrics} metrics, have ${r.length}`,
      r.base,
    );
  }
  const metrics = new Array(numGlyphs);
  let lastAdvance = 0;
  for (let gid = 0; gid < numGlyphs; gid++) {
    if (gid < numberOfHMetrics) {
      lastAdvance = r.u16(gid * 4);
      metrics[gid] = { advanceWidth: lastAdvance, leftSideBearing: r.i16(gid * 4 + 2) };
    } else {
      const lsbAt = numberOfHMetrics * 4 + (gid - numberOfHMetrics) * 2;
      metrics[gid] = { advanceWidth: lastAdvance, leftSideBearing: r.i16(lsbAt) };
    }
  }
  return metrics;
}

const NAME_IDS = {
  0: 'copyright',
  1: 'family',
  2: 'subfamily',
  3: 'uniqueId',
  4: 'fullName',
  5: 'version',
  6: 'postScriptName',
  7: 'trademark',
  8: 'manufacturer',
  9: 'designer',
  10: 'description',
  11: 'vendorUrl',
  12: 'designerUrl',
  13: 'license',
  14: 'licenseUrl',
  16: 'preferredFamily',
  17: 'preferredSubfamily',
  18: 'compatibleFullName',
  19: 'sampleText',
  21: 'wwsFamily',
  22: 'wwsSubfamily',
};

function decodeUtf16Be(bytes) {
  let out = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
  }
  return out;
}

/**
 * Name table. Windows (platform 3) and Unicode (platform 0) records are
 * UTF-16BE; Macintosh (platform 1) records are single-byte. For each name ID
 * we keep the best record: en-US Windows first, then any Unicode, then Mac.
 */
function parseName(r) {
  const count = r.u16(2);
  const storageOffset = r.u16(4);
  const records = [];
  const best = new Map(); // nameId -> {score, value}
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 12;
    const platformId = r.u16(at);
    const encodingId = r.u16(at + 2);
    const languageId = r.u16(at + 4);
    const nameId = r.u16(at + 6);
    const length = r.u16(at + 8);
    const offset = r.u16(at + 10);
    const bytes = r.bytes(storageOffset + offset, length, `name record ${nameId}`);
    let value;
    let score;
    if (platformId === 3 || platformId === 0) {
      value = decodeUtf16Be(bytes);
      score = platformId === 3 && languageId === 0x0409 ? 100 : platformId === 3 ? 80 : 70;
    } else if (platformId === 1) {
      value = bytes.toString('latin1');
      score = languageId === 0 ? 50 : 40;
    } else {
      continue; // unknown platform — not decodable, skip rather than guess
    }
    value = value.replace(/\0+$/g, '');
    records.push({ platformId, encodingId, languageId, nameId, value });
    const previous = best.get(nameId);
    if (!previous || score > previous.score) best.set(nameId, { score, value });
  }
  const names = {};
  for (const [nameId, entry] of best) {
    const key = NAME_IDS[nameId];
    if (key) names[key] = entry.value;
  }
  return { names, records };
}

function parseOs2(r) {
  const version = r.u16(0);
  const result = {
    version,
    avgCharWidth: r.i16(2),
    weightClass: r.u16(4),
    widthClass: r.u16(6),
    fsType: r.u16(8),
    fsSelection: r.length >= 64 ? r.u16(62) : null,
    typoAscender: r.length >= 70 ? r.i16(68) : null,
    typoDescender: r.length >= 72 ? r.i16(70) : null,
    typoLineGap: r.length >= 74 ? r.i16(72) : null,
    winAscent: r.length >= 76 ? r.u16(74) : null,
    winDescent: r.length >= 78 ? r.u16(76) : null,
    // sxHeight / sCapHeight only exist from OS/2 version 2 onwards.
    xHeight: version >= 2 && r.length >= 88 ? r.i16(86) : null,
    capHeight: version >= 2 && r.length >= 90 ? r.i16(88) : null,
  };
  return result;
}

/**
 * post table. Format 2.0 carries custom glyph names; format 3.0 carries
 * none. Standard Macintosh names (indices < 258) are reported as null —
 * embedding the 258-entry standard list is not worth it for an inspector.
 */
function parsePost(r) {
  const format = r.fixed(0);
  const result = {
    format,
    italicAngle: r.fixed(4),
    underlinePosition: r.i16(8),
    underlineThickness: r.i16(10),
    isFixedPitch: r.u32(12) !== 0,
    glyphNames: null,
  };
  if (format === 2) {
    const numGlyphs = r.u16(32);
    const indices = [];
    for (let i = 0; i < numGlyphs; i++) indices.push(r.u16(34 + i * 2));
    let cursor = 34 + numGlyphs * 2;
    const custom = [];
    while (cursor < r.length) {
      const len = r.u8(cursor);
      cursor += 1;
      custom.push(r.bytes(cursor, len, 'post glyph name').toString('latin1'));
      cursor += len;
    }
    result.glyphNames = indices.map((index) => (index >= 258 ? custom[index - 258] ?? null : null));
  }
  return result;
}

/**
 * kern table, format 0 subtables (the classic pair list). Apple-format
 * kern (uint32 version 1.0) is reported as unsupported rather than misread.
 */
function parseKern(r) {
  const pairs = new Map(); // (left << 16 | right) -> value
  const version = r.u16(0);
  if (version === 1 && r.length >= 8 && r.u32(0) === 0x00010000) {
    return { pairs, unsupported: 'Apple-format kern table' };
  }
  const nTables = r.u16(2);
  let cursor = 4;
  for (let t = 0; t < nTables; t++) {
    const length = r.u16(cursor + 2);
    const coverage = r.u16(cursor + 4);
    const format = coverage >> 8;
    if (format === 0) {
      const nPairs = r.u16(cursor + 6);
      for (let i = 0; i < nPairs; i++) {
        const at = cursor + 14 + i * 6;
        const left = r.u16(at);
        const right = r.u16(at + 2);
        const value = r.i16(at + 4);
        pairs.set((left << 16) | right, value);
      }
    }
    if (length === 0) break;
    cursor += length;
  }
  return { pairs, unsupported: null };
}

function kernValue(kern, leftGid, rightGid) {
  if (!kern) return 0;
  return kern.pairs.get((leftGid << 16) | rightGid) ?? 0;
}

module.exports = {
  parseHead,
  parseMaxp,
  parseHhea,
  parseHmtx,
  parseName,
  parseOs2,
  parsePost,
  parseKern,
  kernValue,
  NAME_IDS,
};
