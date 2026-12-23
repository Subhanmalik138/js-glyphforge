'use strict';

const zlib = require('node:zlib');
const { FontError } = require('./errors');
const { Reader } = require('./reader');
const { parseSfntDirectory, searchParams } = require('./sfnt');

/**
 * WOFF 1.0 decoding (and encoding, for round-trip tests and demos).
 * WOFF is just sfnt tables, each optionally zlib-deflated, behind a
 * 44-byte header and a 20-byte-per-table directory. Decoding rebuilds a
 * plain sfnt buffer in memory so the rest of the parser never knows.
 * WOFF2 uses Brotli plus a transformed glyf stream — explicitly rejected.
 */

const WOFF_HEADER_SIZE = 44;
const WOFF_ENTRY_SIZE = 20;

function isWoff(buffer) {
  return buffer.length >= 4 && buffer.toString('latin1', 0, 4) === 'wOFF';
}

function isWoff2(buffer) {
  return buffer.length >= 4 && buffer.toString('latin1', 0, 4) === 'wOF2';
}

function decodeWoff(buffer) {
  if (isWoff2(buffer)) {
    throw new FontError('WOFF2 fonts are not supported (Brotli + transformed outlines); convert to WOFF or TTF first', 0);
  }
  if (!isWoff(buffer)) throw new FontError('not a WOFF font (missing wOFF signature)', 0);
  if (buffer.length < WOFF_HEADER_SIZE) {
    throw new FontError(`truncated WOFF: header needs ${WOFF_HEADER_SIZE} bytes, file has ${buffer.length}`, 0);
  }
  const r = new Reader(buffer);
  const flavor = r.u32(4);
  const length = r.u32(8);
  const numTables = r.u16(12);
  const totalSfntSize = r.u32(16);
  if (length !== buffer.length) {
    throw new FontError(`WOFF length field (${length}) does not match file size (${buffer.length})`, 8);
  }
  const directoryEnd = WOFF_HEADER_SIZE + numTables * WOFF_ENTRY_SIZE;
  if (directoryEnd > buffer.length) {
    throw new FontError(`truncated WOFF: directory for ${numTables} tables overruns the file`, 12);
  }

  const entries = [];
  for (let i = 0; i < numTables; i++) {
    const at = WOFF_HEADER_SIZE + i * WOFF_ENTRY_SIZE;
    const entry = {
      tag: r.tag(at),
      offset: r.u32(at + 4),
      compLength: r.u32(at + 8),
      origLength: r.u32(at + 12),
      origChecksum: r.u32(at + 16),
    };
    if (entry.offset + entry.compLength > buffer.length) {
      throw new FontError(
        `WOFF table '${entry.tag}' points outside the file (offset ${entry.offset}, compressed length ${entry.compLength})`,
        at + 4,
      );
    }
    if (entry.compLength > entry.origLength) {
      throw new FontError(
        `WOFF table '${entry.tag}' compressed length ${entry.compLength} exceeds original length ${entry.origLength}`,
        at + 8,
      );
    }
    entries.push(entry);
  }

  // Rebuild sfnt: offset table, directory, then 4-byte-aligned tables.
  const sfntHeaderSize = 12 + numTables * 16;
  let cursor = sfntHeaderSize;
  const laidOut = entries.map((entry) => {
    const offset = cursor;
    cursor += Math.ceil(entry.origLength / 4) * 4;
    return { ...entry, sfntOffset: offset };
  });
  if (totalSfntSize !== 0 && totalSfntSize < cursor) {
    throw new FontError(`WOFF totalSfntSize (${totalSfntSize}) is smaller than the reconstructed font (${cursor})`, 16);
  }
  const out = Buffer.alloc(cursor);
  const params = searchParams(numTables);
  out.writeUInt32BE(flavor, 0);
  out.writeUInt16BE(numTables, 4);
  out.writeUInt16BE(params.searchRange, 6);
  out.writeUInt16BE(params.entrySelector, 8);
  out.writeUInt16BE(params.rangeShift, 10);

  laidOut.forEach((entry, i) => {
    const at = 12 + i * 16;
    out.write(entry.tag, at, 'latin1');
    out.writeUInt32BE(entry.origChecksum, at + 4);
    out.writeUInt32BE(entry.sfntOffset, at + 8);
    out.writeUInt32BE(entry.origLength, at + 12);

    const stored = buffer.subarray(entry.offset, entry.offset + entry.compLength);
    let data;
    if (entry.compLength === entry.origLength) {
      data = stored; // stored uncompressed
    } else {
      try {
        data = zlib.inflateSync(stored);
      } catch (err) {
        throw new FontError(`WOFF table '${entry.tag}' failed to inflate: ${err.message}`, entry.offset);
      }
    }
    if (data.length !== entry.origLength) {
      throw new FontError(
        `WOFF table '${entry.tag}' inflated to ${data.length} bytes, expected ${entry.origLength}`,
        entry.offset,
      );
    }
    data.copy(out, entry.sfntOffset);
  });
  return out;
}

/**
 * Encode an sfnt buffer as WOFF. Tables are deflated only when that
 * actually shrinks them, per spec. Used by tests and the demo; the parser
 * itself only needs decodeWoff.
 */
function encodeWoff(sfntBuffer, { majorVersion = 1, minorVersion = 0 } = {}) {
  const { sfntVersion, tables } = parseSfntDirectory(sfntBuffer);
  const entries = [...tables.values()].sort((a, b) => (a.tag < b.tag ? -1 : 1));
  const numTables = entries.length;

  const prepared = entries.map((entry) => {
    const raw = sfntBuffer.subarray(entry.offset, entry.offset + entry.length);
    const deflated = zlib.deflateSync(raw, { level: 9 });
    const stored = deflated.length < raw.length ? deflated : raw;
    return { ...entry, stored };
  });

  let cursor = WOFF_HEADER_SIZE + numTables * WOFF_ENTRY_SIZE;
  for (const entry of prepared) {
    entry.woffOffset = cursor;
    cursor += Math.ceil(entry.stored.length / 4) * 4;
  }
  const out = Buffer.alloc(cursor);
  out.write('wOFF', 0, 'latin1');
  out.writeUInt32BE(sfntVersion, 4);
  out.writeUInt32BE(cursor, 8);
  out.writeUInt16BE(numTables, 12);
  out.writeUInt16BE(0, 14); // reserved
  out.writeUInt32BE(sfntBuffer.length, 16); // totalSfntSize
  out.writeUInt16BE(majorVersion, 20);
  out.writeUInt16BE(minorVersion, 22);
  // meta/priv offsets and lengths (24..43) stay zero: no metadata blocks.

  prepared.forEach((entry, i) => {
    const at = WOFF_HEADER_SIZE + i * WOFF_ENTRY_SIZE;
    out.write(entry.tag, at, 'latin1');
    out.writeUInt32BE(entry.woffOffset, at + 4);
    out.writeUInt32BE(entry.stored.length, at + 8);
    out.writeUInt32BE(entry.length, at + 12);
    out.writeUInt32BE(entry.checksum, at + 16);
    entry.stored.copy(out, entry.woffOffset);
  });
  return out;
}

module.exports = { decodeWoff, encodeWoff, isWoff, isWoff2 };
