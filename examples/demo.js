'use strict';

/**
 * Library usage example: build the synthetic font, inspect it, render SVG.
 * Run with: node examples/demo.js
 * For a real font, replace buildSyntheticFont() with fs.readFileSync(path).
 */
const { parseFont, buildSyntheticFont, renderText } = require('../src');

const font = parseFont(buildSyntheticFont({ cmapFormat: 12 }));

console.log(`${font.names.fullName} — ${font.numGlyphs} glyphs, ${font.unitsPerEm} units/em`);
console.log(`mapped code points: ${font.coverage().mapped}`);
console.log(`'A' is glyph ${font.glyphForCodePoint(0x41)}, advance ${font.metrics(2).advanceWidth}`);
console.log(`kern A/O: ${font.kern(2, 3)}`);
console.log(`validation: ${JSON.stringify(font.validate())}`);
console.log(renderText(font, 'AÄO', { fontSize: 120 }));
