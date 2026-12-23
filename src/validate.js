'use strict';

const { pointsBbox } = require('./glyf');

/**
 * Structural validation for CI (`glyphforge check`). Errors are things that
 * will break renderers or subsetters; warnings are spec deviations a font
 * can survive. The input is the object returned by parseFont.
 */

const REQUIRED_TABLES = ['head', 'maxp', 'hhea', 'hmtx', 'cmap', 'name', 'post', 'OS/2'];

function validateFont(font) {
  const errors = [];
  const warnings = [];

  for (const tag of REQUIRED_TABLES) {
    if (!font.tables.has(tag)) errors.push(`missing required table '${tag}'`);
  }
  if (font.flavor === 'truetype') {
    for (const tag of ['glyf', 'loca']) {
      if (!font.tables.has(tag)) errors.push(`missing required table '${tag}' for a TrueType-flavoured font`);
    }
  } else if (font.flavor === 'cff') {
    warnings.push('CFF-flavoured font: outlines are not inspected');
  }

  for (const result of font.tableChecksums) {
    if (!result.ok) {
      errors.push(
        `table '${result.tag}' checksum mismatch (directory 0x${result.expected.toString(16)}, ` +
        `actual 0x${result.actual.toString(16)})`,
      );
    }
  }
  if (!font.wholeFontChecksumOk) {
    warnings.push('whole-font checksum is not 0xB1B0AFBA (head.checksumAdjustment may be stale)');
  }

  if (font.unitsPerEm === 0) errors.push('head.unitsPerEm is 0');
  if (font.numGlyphs === 0) errors.push('maxp.numGlyphs is 0');

  // cmap must not reference glyphs that do not exist.
  if (font.cmap) {
    const maxGid = font.cmap.maxGlyphId();
    if (maxGid >= font.numGlyphs) {
      errors.push(`cmap maps to glyph ${maxGid} but the font has only ${font.numGlyphs} glyphs`);
    }
    if (font.cmap.coverage().mapped === 0) warnings.push('cmap maps no code points');
  }

  // hmtx coverage (parse already enforces length; double-check the shape).
  if (font.metricsList && font.metricsList.length !== font.numGlyphs) {
    errors.push(`hmtx covers ${font.metricsList.length} glyphs, expected ${font.numGlyphs}`);
  }

  // loca monotonicity and range.
  if (font.loca) {
    const glyfLength = font.tables.get('glyf')?.length ?? 0;
    for (let gid = 0; gid < font.loca.length; gid++) {
      if (gid > 0 && font.loca[gid] < font.loca[gid - 1]) {
        errors.push(`loca offsets decrease at glyph ${gid} (${font.loca[gid - 1]} -> ${font.loca[gid]})`);
        break;
      }
      if (font.loca[gid] > glyfLength) {
        errors.push(`loca offset for glyph ${gid} (${font.loca[gid]}) exceeds glyf table length (${glyfLength})`);
        break;
      }
    }
  }

  // Glyph header bounding boxes vs actual outline points. Control points
  // define the box, so they should agree within a couple of units; some
  // production fonts pad boxes for hinting, hence warning, not error.
  if (font.flavor === 'truetype' && font.loca) {
    const tolerance = Math.max(2, Math.round(font.unitsPerEm * 0.01));
    let bboxMismatches = 0;
    let unreadable = 0;
    let firstMismatch = null;
    for (let gid = 0; gid < font.numGlyphs; gid++) {
      let outline;
      try {
        outline = font.outline(gid);
      } catch {
        unreadable += 1;
        continue;
      }
      if (outline.empty || !outline.bbox) continue;
      const actual = pointsBbox(outline.contours);
      if (!actual) continue;
      const drift = Math.max(
        Math.abs(actual.xMin - outline.bbox.xMin),
        Math.abs(actual.yMin - outline.bbox.yMin),
        Math.abs(actual.xMax - outline.bbox.xMax),
        Math.abs(actual.yMax - outline.bbox.yMax),
      );
      if (drift > tolerance) {
        bboxMismatches += 1;
        if (firstMismatch === null) firstMismatch = gid;
      }
    }
    if (bboxMismatches > 0) {
      warnings.push(
        `${bboxMismatches} glyph(s) have header bounding boxes differing from outline points ` +
        `by more than ${tolerance} units (first: gid ${firstMismatch})`,
      );
    }
    if (unreadable > 0) {
      warnings.push(`${unreadable} glyph(s) could not be read (e.g. point-matching composites)`);
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

module.exports = { validateFont, REQUIRED_TABLES };
