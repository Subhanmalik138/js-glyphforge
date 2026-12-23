'use strict';

const { FontError } = require('./errors');

/**
 * cmap: Unicode code point -> glyph ID mapping. Implements subtable
 * formats 0 (byte), 4 (BMP segments), 6 (trimmed array) and 12 (full
 * Unicode groups), picks the best subtable the font offers, and can walk
 * the mapping backwards (gid -> code points) and summarise coverage.
 */

function parseFormat0(r, at) {
  const glyphs = r.bytes(at + 6, 256, 'cmap format 0 glyph array');
  return {
    format: 0,
    lookup(cp) { return cp >= 0 && cp < 256 ? glyphs[cp] : 0; },
    entries() {
      const out = [];
      for (let cp = 0; cp < 256; cp++) if (glyphs[cp] !== 0) out.push([cp, glyphs[cp]]);
      return out;
    },
  };
}

function parseFormat6(r, at) {
  const firstCode = r.u16(at + 6);
  const entryCount = r.u16(at + 8);
  const glyphs = [];
  for (let i = 0; i < entryCount; i++) glyphs.push(r.u16(at + 10 + i * 2));
  return {
    format: 6,
    lookup(cp) {
      const i = cp - firstCode;
      return i >= 0 && i < entryCount ? glyphs[i] : 0;
    },
    entries() {
      const out = [];
      glyphs.forEach((gid, i) => { if (gid !== 0) out.push([firstCode + i, gid]); });
      return out;
    },
  };
}

function parseFormat4(r, at) {
  const length = r.u16(at + 2);
  const segCount = r.u16(at + 6) / 2;
  if (!Number.isInteger(segCount) || segCount < 1) {
    throw new FontError(`cmap format 4 has invalid segCountX2 ${r.u16(at + 6)}`, r.base + at + 6);
  }
  const endCodesAt = at + 14;
  const startCodesAt = endCodesAt + segCount * 2 + 2; // + reservedPad
  const idDeltasAt = startCodesAt + segCount * 2;
  const idRangeOffsetsAt = idDeltasAt + segCount * 2;
  const segments = [];
  for (let i = 0; i < segCount; i++) {
    segments.push({
      end: r.u16(endCodesAt + i * 2),
      start: r.u16(startCodesAt + i * 2),
      delta: r.i16(idDeltasAt + i * 2),
      rangeOffset: r.u16(idRangeOffsetsAt + i * 2),
      rangeOffsetAt: idRangeOffsetsAt + i * 2,
    });
  }
  const lookup = (cp) => {
    if (cp < 0 || cp > 0xffff) return 0;
    // Segments are sorted by end code; linear scan is fine for inspector
    // workloads and avoids binary-search edge cases around the 0xFFFF
    // sentinel segment.
    for (const seg of segments) {
      if (cp > seg.end) continue;
      if (cp < seg.start) return 0;
      if (seg.rangeOffset === 0) return (cp + seg.delta) & 0xffff;
      const glyphIndexAt = seg.rangeOffsetAt + seg.rangeOffset + (cp - seg.start) * 2;
      if (glyphIndexAt + 2 > at + length) {
        throw new FontError('cmap format 4 glyph index points outside the subtable', r.base + glyphIndexAt);
      }
      const gid = r.u16(glyphIndexAt);
      return gid === 0 ? 0 : (gid + seg.delta) & 0xffff;
    }
    return 0;
  };
  return {
    format: 4,
    lookup,
    entries() {
      const out = [];
      for (const seg of segments) {
        if (seg.start === 0xffff && seg.end === 0xffff) continue; // sentinel
        for (let cp = seg.start; cp <= seg.end; cp++) {
          const gid = lookup(cp);
          if (gid !== 0) out.push([cp, gid]);
        }
      }
      return out;
    },
  };
}

function parseFormat12(r, at) {
  const nGroups = r.u32(at + 12);
  const groups = [];
  for (let i = 0; i < nGroups; i++) {
    const g = at + 16 + i * 12;
    groups.push({
      start: r.u32(g),
      end: r.u32(g + 4),
      startGlyph: r.u32(g + 8),
    });
  }
  return {
    format: 12,
    groups,
    lookup(cp) {
      // Binary search: groups are sorted and non-overlapping.
      let lo = 0;
      let hi = groups.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const group = groups[mid];
        if (cp < group.start) hi = mid - 1;
        else if (cp > group.end) lo = mid + 1;
        else return group.startGlyph + (cp - group.start);
      }
      return 0;
    },
    entries(limit = Infinity) {
      const out = [];
      for (const group of groups) {
        for (let cp = group.start; cp <= group.end; cp++) {
          const gid = group.startGlyph + (cp - group.start);
          if (gid !== 0) {
            out.push([cp, gid]);
            if (out.length >= limit) return out;
          }
        }
      }
      return out;
    },
    /** Exact mapped count without materialising every entry. */
    count() {
      let total = 0;
      for (const group of groups) {
        let size = group.end - group.start + 1;
        if (group.startGlyph === 0) size -= 1; // first code point maps to .notdef
        total += Math.max(0, size);
      }
      return total;
    },
  };
}

const FORMAT_PARSERS = { 0: parseFormat0, 4: parseFormat4, 6: parseFormat6, 12: parseFormat12 };

/** Preference score for a subtable: full-Unicode first, then BMP Unicode. */
function subtableScore(platformId, encodingId, format) {
  if (format === 12 && platformId === 3 && encodingId === 10) return 100;
  if (format === 12 && platformId === 0) return 90;
  if (format === 4 && platformId === 3 && encodingId === 1) return 80;
  if (format === 4 && platformId === 0) return 70;
  if (format === 12) return 60;
  if (format === 4) return 50;
  if (format === 6) return 40;
  if (format === 0) return 30;
  return 0;
}

/**
 * Parse a cmap table and return the best supported subtable wrapped with
 * lookup / reverse / coverage helpers, plus the full subtable inventory.
 */
function parseCmap(r) {
  const numTables = r.u16(2);
  const subtables = [];
  for (let i = 0; i < numTables; i++) {
    const at = 4 + i * 8;
    const platformId = r.u16(at);
    const encodingId = r.u16(at + 2);
    const offset = r.u32(at + 4);
    let format = null;
    try {
      format = r.u16(offset);
    } catch {
      format = null; // broken record — inventory it, but it cannot win
    }
    subtables.push({ platformId, encodingId, offset, format });
  }
  const candidates = subtables
    .filter((s) => FORMAT_PARSERS[s.format])
    .sort((a, b) =>
      subtableScore(b.platformId, b.encodingId, b.format) -
      subtableScore(a.platformId, a.encodingId, a.format));
  if (candidates.length === 0) {
    const seen = subtables.map((s) => `${s.platformId}/${s.encodingId} fmt ${s.format}`).join(', ');
    throw new FontError(`no supported cmap subtable (found: ${seen || 'none'}; supported formats: 0, 4, 6, 12)`, r.base);
  }
  const chosen = candidates[0];
  const impl = FORMAT_PARSERS[chosen.format](r, chosen.offset);

  return {
    platformId: chosen.platformId,
    encodingId: chosen.encodingId,
    format: chosen.format,
    subtables,
    lookup: impl.lookup,

    /** Code points that map to `gid`, capped so huge fonts stay cheap. */
    reverse(gid, limit = 64) {
      if (gid === 0) return [];
      const out = [];
      if (impl.format === 12) {
        // Solve algebraically per group instead of walking every code point.
        for (const group of impl.groups) {
          const span = group.end - group.start;
          if (gid >= group.startGlyph && gid <= group.startGlyph + span) {
            out.push(group.start + (gid - group.startGlyph));
            if (out.length >= limit) break;
          }
        }
        return out;
      }
      for (const [cp, mapped] of impl.entries()) {
        if (mapped === gid) {
          out.push(cp);
          if (out.length >= limit) break;
        }
      }
      return out;
    },

    /** Largest glyph ID the cmap can produce (for validation). */
    maxGlyphId() {
      if (impl.format === 12) {
        let max = 0;
        for (const group of impl.groups) {
          max = Math.max(max, group.startGlyph + (group.end - group.start));
        }
        return max;
      }
      let max = 0;
      for (const [, gid] of impl.entries()) max = Math.max(max, gid);
      return max;
    },

    /** { mapped, min, max, ranges, rangesTruncated } coverage summary. */
    coverage(maxRanges = 512) {
      if (impl.format === 12) {
        let min = null;
        let max = null;
        const ranges = [];
        for (const group of impl.groups) {
          let start = group.start;
          if (group.startGlyph === 0) start += 1;
          if (start > group.end) continue;
          if (min === null) min = start;
          max = group.end;
          if (ranges.length < maxRanges) ranges.push([start, group.end]);
        }
        return {
          mapped: impl.count(),
          min,
          max,
          ranges,
          rangesTruncated: impl.groups.length > ranges.length,
        };
      }
      const entries = impl.entries();
      const ranges = [];
      let truncated = false;
      for (const [cp] of entries) {
        const last = ranges[ranges.length - 1];
        if (last && cp === last[1] + 1) last[1] = cp;
        else if (ranges.length < maxRanges) ranges.push([cp, cp]);
        else truncated = true;
      }
      return {
        mapped: entries.length,
        min: entries.length ? entries[0][0] : null,
        max: entries.length ? entries[entries.length - 1][0] : null,
        ranges,
        rangesTruncated: truncated,
      };
    },
  };
}

module.exports = { parseCmap };
