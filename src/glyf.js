'use strict';

const { FontError } = require('./errors');

/**
 * TrueType glyph outlines: loca offsets, simple glyphs (flag run-length
 * encoding, short/same coordinate deltas) and composite glyphs (XY offsets
 * with uniform, per-axis or full 2x2 scale). Points come back as contours
 * of { x, y, onCurve } in font units, y-up.
 */

const FLAG_ON_CURVE = 0x01;
const FLAG_X_SHORT = 0x02;
const FLAG_Y_SHORT = 0x04;
const FLAG_REPEAT = 0x08;
const FLAG_X_SAME_OR_POSITIVE = 0x10;
const FLAG_Y_SAME_OR_POSITIVE = 0x20;

const COMP_ARG_WORDS = 0x0001;
const COMP_ARGS_XY = 0x0002;
const COMP_SCALE = 0x0008;
const COMP_MORE = 0x0020;
const COMP_XY_SCALE = 0x0040;
const COMP_2X2 = 0x0080;
const COMP_INSTRUCTIONS = 0x0100;

const MAX_COMPOSITE_DEPTH = 10;

/** loca offsets for every glyph, plus the end sentinel (numGlyphs + 1). */
function parseLoca(r, indexToLocFormat, numGlyphs) {
  const offsets = new Array(numGlyphs + 1);
  if (indexToLocFormat === 0) {
    for (let i = 0; i <= numGlyphs; i++) offsets[i] = r.u16(i * 2) * 2;
  } else if (indexToLocFormat === 1) {
    for (let i = 0; i <= numGlyphs; i++) offsets[i] = r.u32(i * 4);
  } else {
    throw new FontError(`head.indexToLocFormat must be 0 or 1, got ${indexToLocFormat}`, r.base);
  }
  return offsets;
}

function parseSimpleGlyph(r, at, numberOfContours) {
  const endPts = [];
  for (let i = 0; i < numberOfContours; i++) endPts.push(r.u16(at + 10 + i * 2));
  let cursor = at + 10 + numberOfContours * 2;
  const instructionLength = r.u16(cursor);
  cursor += 2 + instructionLength; // hinting bytecode: skipped, not executed
  const pointCount = numberOfContours === 0 ? 0 : endPts[numberOfContours - 1] + 1;

  const flags = [];
  while (flags.length < pointCount) {
    const flag = r.u8(cursor);
    cursor += 1;
    flags.push(flag);
    if (flag & FLAG_REPEAT) {
      const repeats = r.u8(cursor);
      cursor += 1;
      for (let i = 0; i < repeats; i++) flags.push(flag);
    }
  }
  if (flags.length !== pointCount) {
    throw new FontError(
      `glyph flag repeat overruns point count (${flags.length} flags for ${pointCount} points)`,
      r.base + at,
    );
  }

  const xs = new Array(pointCount);
  let x = 0;
  for (let i = 0; i < pointCount; i++) {
    const flag = flags[i];
    if (flag & FLAG_X_SHORT) {
      const delta = r.u8(cursor);
      cursor += 1;
      x += flag & FLAG_X_SAME_OR_POSITIVE ? delta : -delta;
    } else if (!(flag & FLAG_X_SAME_OR_POSITIVE)) {
      x += r.i16(cursor);
      cursor += 2;
    } // else: same x as previous point, no bytes stored
    xs[i] = x;
  }
  const ys = new Array(pointCount);
  let y = 0;
  for (let i = 0; i < pointCount; i++) {
    const flag = flags[i];
    if (flag & FLAG_Y_SHORT) {
      const delta = r.u8(cursor);
      cursor += 1;
      y += flag & FLAG_Y_SAME_OR_POSITIVE ? delta : -delta;
    } else if (!(flag & FLAG_Y_SAME_OR_POSITIVE)) {
      y += r.i16(cursor);
      cursor += 2;
    }
    ys[i] = y;
  }

  const contours = [];
  let start = 0;
  for (const end of endPts) {
    const contour = [];
    for (let i = start; i <= end; i++) {
      contour.push({ x: xs[i], y: ys[i], onCurve: (flags[i] & FLAG_ON_CURVE) !== 0 });
    }
    contours.push(contour);
    start = end + 1;
  }
  return contours;
}

/**
 * Read one glyph by ID.
 * `context` = { glyf: Reader, loca: number[], numGlyphs }.
 * Returns { gid, empty, composite, bbox, contours, components? }.
 */
function readGlyph(context, gid, depth = 0, seen = new Set()) {
  const { glyf, loca, numGlyphs } = context;
  if (!Number.isInteger(gid) || gid < 0 || gid >= numGlyphs) {
    throw new FontError(`glyph ID ${gid} out of range (font has ${numGlyphs} glyphs)`);
  }
  if (depth > MAX_COMPOSITE_DEPTH) {
    throw new FontError(`composite glyph nesting deeper than ${MAX_COMPOSITE_DEPTH} at gid ${gid}`);
  }
  if (seen.has(gid)) {
    throw new FontError(`composite glyph cycle detected at gid ${gid}`);
  }
  const start = loca[gid];
  const end = loca[gid + 1];
  if (end < start) {
    throw new FontError(`loca offsets decrease at gid ${gid} (${start} -> ${end})`, glyf.base + start);
  }
  if (start === end) {
    return { gid, empty: true, composite: false, bbox: null, contours: [] };
  }
  if (end > glyf.length) {
    throw new FontError(
      `glyph ${gid} extends past the glyf table (${end} > ${glyf.length})`,
      glyf.base + start,
    );
  }
  const numberOfContours = glyf.i16(start);
  const bbox = {
    xMin: glyf.i16(start + 2),
    yMin: glyf.i16(start + 4),
    xMax: glyf.i16(start + 6),
    yMax: glyf.i16(start + 8),
  };
  if (numberOfContours >= 0) {
    return {
      gid,
      empty: numberOfContours === 0,
      composite: false,
      bbox,
      contours: parseSimpleGlyph(glyf, start, numberOfContours),
    };
  }

  // Composite glyph: a list of component glyphs with transforms.
  seen.add(gid);
  const contours = [];
  const components = [];
  let cursor = start + 10;
  let flags;
  do {
    flags = glyf.u16(cursor);
    const componentGid = glyf.u16(cursor + 2);
    cursor += 4;
    let arg1;
    let arg2;
    if (flags & COMP_ARG_WORDS) {
      arg1 = glyf.i16(cursor);
      arg2 = glyf.i16(cursor + 2);
      cursor += 4;
    } else {
      arg1 = glyf.i8(cursor);
      arg2 = glyf.i8(cursor + 1);
      cursor += 2;
    }
    if (!(flags & COMP_ARGS_XY)) {
      throw new FontError(
        `composite glyph ${gid} uses point-matching arguments for component ${componentGid}, which GlyphForge does not resolve`,
        glyf.base + cursor,
      );
    }
    let a = 1;
    let b = 0;
    let c = 0;
    let d = 1;
    if (flags & COMP_SCALE) {
      a = d = glyf.f2dot14(cursor);
      cursor += 2;
    } else if (flags & COMP_XY_SCALE) {
      a = glyf.f2dot14(cursor);
      d = glyf.f2dot14(cursor + 2);
      cursor += 4;
    } else if (flags & COMP_2X2) {
      a = glyf.f2dot14(cursor);
      b = glyf.f2dot14(cursor + 2);
      c = glyf.f2dot14(cursor + 4);
      d = glyf.f2dot14(cursor + 6);
      cursor += 8;
    }
    components.push({ gid: componentGid, dx: arg1, dy: arg2, matrix: [a, b, c, d] });
    const child = readGlyph(context, componentGid, depth + 1, seen);
    for (const contour of child.contours) {
      contours.push(contour.map((p) => ({
        x: p.x * a + p.y * b + arg1,
        y: p.x * c + p.y * d + arg2,
        onCurve: p.onCurve,
      })));
    }
  } while (flags & COMP_MORE);
  seen.delete(gid);
  return { gid, empty: contours.length === 0, composite: true, bbox, contours, components };
}

/** Bounding box of outline points (control points included), or null. */
function pointsBbox(contours) {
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
  return bbox;
}

module.exports = { parseLoca, readGlyph, pointsBbox };
