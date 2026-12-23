'use strict';

const { FontError } = require('./errors');

/**
 * Bounds-checked big-endian reader over a Buffer (sfnt is big-endian
 * throughout). Every read validates its range first and raises a FontError
 * carrying the failing offset instead of leaking a Node RangeError.
 */
class Reader {
  constructor(buffer, baseOffset = 0) {
    if (!Buffer.isBuffer(buffer)) throw new TypeError('Reader expects a Buffer');
    this.buf = buffer;
    this.base = baseOffset; // absolute offset of buf[0] in the original file
    this.pos = 0;
  }

  get length() { return this.buf.length; }
  get remaining() { return this.buf.length - this.pos; }

  ensure(offset, size, what = 'value') {
    if (!Number.isInteger(offset) || offset < 0 || offset + size > this.buf.length) {
      throw new FontError(
        `truncated font: cannot read ${what} (${size} bytes) — table is ${this.buf.length} bytes`,
        this.base + Math.max(0, offset),
      );
    }
  }

  u8(offset) { this.ensure(offset, 1, 'uint8'); return this.buf.readUInt8(offset); }
  i8(offset) { this.ensure(offset, 1, 'int8'); return this.buf.readInt8(offset); }
  u16(offset) { this.ensure(offset, 2, 'uint16'); return this.buf.readUInt16BE(offset); }
  i16(offset) { this.ensure(offset, 2, 'int16'); return this.buf.readInt16BE(offset); }
  u32(offset) { this.ensure(offset, 4, 'uint32'); return this.buf.readUInt32BE(offset); }
  i32(offset) { this.ensure(offset, 4, 'int32'); return this.buf.readInt32BE(offset); }

  /** Signed 64-bit (Mac-epoch timestamps in `head`). Returned as BigInt. */
  i64(offset) {
    this.ensure(offset, 8, 'int64');
    return this.buf.readBigInt64BE(offset);
  }

  /** F2DOT14 fixed point, used for composite glyph scales. */
  f2dot14(offset) { return this.i16(offset) / 16384; }

  /** 16.16 fixed point, used for version numbers and italic angle. */
  fixed(offset) { return this.i32(offset) / 65536; }

  /** Four-character table tag, e.g. 'head', 'OS/2'. */
  tag(offset) {
    this.ensure(offset, 4, 'tag');
    return this.buf.toString('latin1', offset, offset + 4);
  }

  bytes(offset, size, what = 'bytes') {
    this.ensure(offset, size, what);
    return this.buf.subarray(offset, offset + size);
  }

  /** A Reader over a slice, keeping absolute offsets for error messages. */
  slice(offset, size, what = 'table') {
    this.ensure(offset, size, what);
    return new Reader(this.buf.subarray(offset, offset + size), this.base + offset);
  }
}

module.exports = { Reader };
