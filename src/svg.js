'use strict';

/**
 * SVG rendering of TrueType quadratic outlines. The one subtlety that
 * matters: consecutive off-curve points imply an on-curve point at their
 * midpoint, and a contour may start off-curve. Both are handled by
 * normalising each contour to an explicit on-curve start, then walking it
 * cyclically.
 */

function fmt(n) {
  const rounded = Math.round(n * 100) / 100;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function escapeXml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const midpoint = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, onCurve: true });

/**
 * Convert one contour to SVG path commands. `transform(point)` maps font
 * coordinates to output coordinates (scale, pen offset, y-flip).
 */
function contourToPath(contour, transform = (p) => p) {
  if (!contour || contour.length === 0) return '';
  const points = contour;
  let start;
  let rest;
  if (points[0].onCurve) {
    start = points[0];
    rest = points.slice(1);
  } else if (points[points.length - 1].onCurve) {
    start = points[points.length - 1];
    rest = points.slice(0, -1);
  } else {
    // Starts and ends off-curve: implied on-curve point at the midpoint.
    start = midpoint(points[points.length - 1], points[0]);
    rest = points;
  }
  const s = transform(start);
  let d = `M${fmt(s.x)} ${fmt(s.y)}`;
  for (let i = 0; i < rest.length; i++) {
    const p = rest[i];
    if (p.onCurve) {
      const t = transform(p);
      d += `L${fmt(t.x)} ${fmt(t.y)}`;
    } else {
      const next = rest[i + 1] ?? start;
      const end = next.onCurve ? next : midpoint(p, next);
      const c = transform(p);
      const e = transform(end);
      d += `Q${fmt(c.x)} ${fmt(c.y)} ${fmt(e.x)} ${fmt(e.y)}`;
      if (next.onCurve) i += 1; // consumed as the curve endpoint
    }
  }
  return `${d}Z`;
}

function glyphToPath(contours, transform) {
  return contours.map((contour) => contourToPath(contour, transform)).filter(Boolean).join('');
}

/**
 * Lay out a string with advance widths and kern pairs, and return a
 * standalone SVG document. `font` is the object returned by parseFont
 * (duck-typed: unitsPerEm, ascender, descender, glyphForCodePoint,
 * metrics, kern, outline).
 */
function renderText(font, text, { fontSize = 100, title } = {}) {
  const scale = fontSize / font.unitsPerEm;
  const glyphs = [...String(text)].map((char) => ({
    char,
    codePoint: char.codePointAt(0),
    gid: font.glyphForCodePoint(char.codePointAt(0)),
  }));
  let pen = 0; // in font units
  const placed = glyphs.map((glyph, i) => {
    const x = pen;
    pen += font.metrics(glyph.gid).advanceWidth;
    if (i + 1 < glyphs.length) pen += font.kern(glyph.gid, glyphs[i + 1].gid);
    return { ...glyph, x };
  });
  const width = Math.max(1, pen * scale);
  const ascender = font.ascender ?? font.unitsPerEm * 0.8;
  const descender = font.descender ?? -font.unitsPerEm * 0.2;
  const height = Math.max(1, (ascender - descender) * scale);
  const baseline = ascender * scale;

  const paths = placed.map(({ gid, x }) => {
    const outline = font.outline(gid);
    if (outline.empty) return '';
    const transform = (p) => ({
      x: (x + p.x) * scale,
      y: baseline - p.y * scale, // font y-up -> SVG y-down
    });
    return glyphToPath(outline.contours, transform);
  }).filter(Boolean);

  const label = title ?? String(text);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${fmt(width)} ${fmt(height)}" ` +
      `width="${fmt(width)}" height="${fmt(height)}" role="img">`,
    `<title>${escapeXml(label)}</title>`,
    ...paths.map((d) => `<path d="${d}" fill-rule="evenodd"/>`),
    '</svg>',
    '',
  ].join('\n');
}

/** Render a single glyph (by gid) as a standalone SVG document. */
function renderGlyph(font, gid, { fontSize = 200 } = {}) {
  const scale = fontSize / font.unitsPerEm;
  const outline = font.outline(gid);
  const advance = font.metrics(gid).advanceWidth;
  const ascender = font.ascender ?? font.unitsPerEm * 0.8;
  const descender = font.descender ?? -font.unitsPerEm * 0.2;
  const width = Math.max(1, advance * scale);
  const height = Math.max(1, (ascender - descender) * scale);
  const baseline = ascender * scale;
  const transform = (p) => ({ x: p.x * scale, y: baseline - p.y * scale });
  const d = glyphToPath(outline.contours, transform);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${fmt(width)} ${fmt(height)}" ` +
      `width="${fmt(width)}" height="${fmt(height)}" role="img">`,
    `<title>glyph ${gid}</title>`,
    ...(d ? [`<path d="${d}" fill-rule="evenodd"/>`] : []),
    '</svg>',
    '',
  ].join('\n');
}

module.exports = { contourToPath, glyphToPath, renderText, renderGlyph, escapeXml };
