'use strict';

const { FontError } = require('./errors');
const { parseFont } = require('./font');
const { buildSyntheticFont } = require('./builder');
const { decodeWoff, encodeWoff } = require('./woff');
const { renderText, renderGlyph, contourToPath, glyphToPath, escapeXml } = require('./svg');
const { validateFont } = require('./validate');

module.exports = {
  FontError,
  parseFont,
  buildSyntheticFont,
  decodeWoff,
  encodeWoff,
  renderText,
  renderGlyph,
  contourToPath,
  glyphToPath,
  escapeXml,
  validateFont,
};
