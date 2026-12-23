'use strict';

/** Error raised for malformed or unsupported font data. Carries the byte
 * offset at which the problem was detected when known, so callers (and CI
 * logs) can point at the exact spot in the file. */
class FontError extends Error {
  constructor(message, offset) {
    super(offset === undefined ? message : `${message} (at offset ${offset})`);
    this.name = 'FontError';
    this.offset = offset === undefined ? null : offset;
  }
}

module.exports = { FontError };
