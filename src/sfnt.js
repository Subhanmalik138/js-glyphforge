'use strict';

const { FontError } = require('./errors');
const { Reader } = require('./reader');

/**
 * sfnt container parsing: the offset table and table directory shared by
 * TrueType-flavoured (glyf outlines) and CFF-flavoured ('OTTO') OpenType
 * fonts. Also owns checksum math, which both the parser and the synthetic
 * font builder need.
 */

const FLAVORS = new Map([
  [0x00010000, 'truetype'],
  [0x74727565, 'truetype'], // 'true'
  [0x4f54544f, 'cff'], //      'OTTO'
  [0x74797031, 'type1'], //    'typ1'
]);

/** Sum of big-endian uint32 words, table padded with zeros to 4 bytes. */
function tableChecksum(buffer, { zeroChecksumAdjustment = false } = {}) {
  let sum = 0;
  const paddedLength = Math.ceil(buffer.length / 4) * 4;
  for (let i = 0; i < paddedLength; i += 4) {
    let word = 0;
    for (let j = 0; j < 4; j++) {
      let byte = i + j < buffer.length ? buffer[i + j] : 0;
      // The head table's checksumAdjustment field (offset 8) is treated as
      // zero when computing the head table's own checksum.
      if (zeroChecksumAdjustment && i + j >= 8 && i + j < 12) byte = 0;
      word = (word * 256 + byte) >>> 0;
    }
    sum = (sum + word) >>> 0;
  }
  return sum >>> 0;
}

/** Checksum of the whole font file (padded to a multiple of 4). */
function fontChecksum(buffer) {
  return tableChecksum(buffer);
}

const MAGIC_CHECKSUM = 0xb1b0afba;

/**
 * Parse the offset table + table directory.
 * Returns { flavor, sfntVersion, numTables, tables: Map<tag, entry> } where
 * entry = { tag, checksum, offset, length }.
 */
function parseSfntDirectory(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new TypeError('parseSfntDirectory expects a Buffer');
  const r = new Reader(buffer);
  if (buffer.length < 12) {
    throw new FontError(`truncated font: offset table needs 12 bytes, file has ${buffer.length}`, 0);
  }
  const signature = r.tag(0);
  if (signature === 'wOFF' || signature === 'wOF2') {
    throw new FontError(`${signature} is a web-font wrapper, not raw sfnt — decode it first`, 0);
  }
  if (signature === 'ttcf') {
    throw new FontError('TrueType Collections (.ttc) are not supported; extract a single font first', 0);
  }
  const sfntVersion = r.u32(0);
  const flavor = FLAVORS.get(sfntVersion);
  if (!flavor) {
    throw new FontError(
      `bad sfnt magic 0x${sfntVersion.toString(16).padStart(8, '0')} ` +
      `(expected 0x00010000, 'true' or 'OTTO')`,
      0,
    );
  }
  const numTables = r.u16(4);
  const directoryBytes = 12 + numTables * 16;
  if (directoryBytes > buffer.length) {
    throw new FontError(
      `truncated font: table directory for ${numTables} tables needs ${directoryBytes} bytes, file has ${buffer.length}`,
      4,
    );
  }
  const tables = new Map();
  for (let i = 0; i < numTables; i++) {
    const at = 12 + i * 16;
    const tag = r.tag(at);
    const checksum = r.u32(at + 4);
    const offset = r.u32(at + 8);
    const length = r.u32(at + 12);
    if (offset > buffer.length || offset + length > buffer.length) {
      throw new FontError(
        `table '${tag}' points outside the file (offset ${offset}, length ${length}, file is ${buffer.length} bytes)`,
        at + 8,
      );
    }
    if (tables.has(tag)) {
      throw new FontError(`duplicate table '${tag}' in directory`, at);
    }
    tables.set(tag, { tag, checksum, offset, length });
  }
  return { flavor, sfntVersion, numTables, tables };
}

/** Verify one table's directory checksum against its actual bytes. */
function verifyTableChecksum(buffer, entry) {
  const bytes = buffer.subarray(entry.offset, entry.offset + entry.length);
  const actual = tableChecksum(bytes, { zeroChecksumAdjustment: entry.tag === 'head' });
  return { tag: entry.tag, expected: entry.checksum >>> 0, actual, ok: actual === (entry.checksum >>> 0) };
}

/** Search-range fields for an offset table with `numTables` entries. */
function searchParams(numTables) {
  const maxPower = Math.floor(Math.log2(Math.max(1, numTables)));
  const searchRange = 16 * 2 ** maxPower;
  return {
    searchRange,
    entrySelector: maxPower,
    rangeShift: numTables * 16 - searchRange,
  };
}

module.exports = {
  MAGIC_CHECKSUM,
  tableChecksum,
  fontChecksum,
  parseSfntDirectory,
  verifyTableChecksum,
  searchParams,
};
