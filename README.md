# GlyphForge

A zero-dependency TrueType/OpenType/WOFF font inspector and glyph renderer
for Node.js ≥ 18. The sfnt container, `cmap`, `glyf` outlines, composite
glyphs, kerning and WOFF compression are all parsed by hand — no font
library, no native code, nothing to install.

Font files are opaque binaries, and the tools that open them are usually
heavyweight GUI editors or Python stacks. GlyphForge answers the questions
you actually have in a build pipeline or a debugging session — *what glyphs
does this font map, is it structurally sound, what does this glyph look
like, did subsetting corrupt a checksum?* — from the command line, with
JSON output and CI-friendly exit codes.

## Quick start

```sh
node src/cli.js demo                 # synthetic font, built in memory
node src/cli.js info font.ttf        # metadata, coverage, checksums
node src/cli.js tables font.woff     # table directory + checksum status
node src/cli.js glyph font.ttf Ä     # outline, metrics, components
node src/cli.js glyph font.ttf U+1F600 --json
node src/cli.js render font.ttf "Hello" --size 96 --out hello.svg
node src/cli.js check font.ttf       # exit 0 valid / 1 invalid, for CI
cat font.ttf | node src/cli.js info -   # stdin works too
```

`demo` needs no font file: it builds a small deterministic TrueType font
byte by byte (`.notdef`, space, `A`, `O`, composite `Ä`, period) and runs
the full pipeline on it.

```text
$ node src/cli.js demo
GlyphForge demo — synthetic font built in memory, no file needed.

Family                           GlyphForge Demo
Subfamily                        Regular
Full name                        GlyphForge Demo Regular
PostScript name                  GlyphForgeDemo-Regular
Version                          Version 1.000
Designer                         GlyphForge Contributors
Flavor                           truetype (sfnt)
Units per em                     1000
Glyphs                           6
Tables                           11
Ascender / descender / line gap  900 / -200 / 100
Weight / width class             400 / 5
Cap height                       700
cmap                             platform 3/1, format 4
Mapped code points               5
Code point range                 U+0020 .. U+00C4
Table checksums                  ok
Whole-font checksum              ok (0xB1B0AFBA)

Glyph 4 (Adieresis) for U+00C4
  advance width     560
  ...
  contours / points 4 / 18
check: OK
```

Against a production font:

```text
$ node src/cli.js info /usr/share/fonts/truetype/dejavu/DejaVuSans.ttf
Family                           DejaVu Sans
Subfamily                        Book
PostScript name                  DejaVuSans
Version                          Version 2.37
Units per em                     2048
Glyphs                           6253
Tables                           20
cmap                             platform 3/10, format 12
Mapped code points               5918
Code point range                 U+0020 .. U+1F643
Table checksums                  ok
Whole-font checksum              ok (0xB1B0AFBA)
```

## What it parses

- **sfnt container** — offset table and table directory with bounds checks;
  TrueType (`0x00010000`, `'true'`) and CFF-flavoured (`'OTTO'`) fonts;
  per-table checksum verification (with `head.checksumAdjustment` zeroed,
  per spec) and the whole-font `0xB1B0AFBA` check. Truncation and bad
  magic raise a `FontError` carrying the byte offset.
- **Metadata tables** — `head` (unitsPerEm, bbox, macStyle, loca format,
  Mac-epoch dates), `maxp`, `hhea`, `hmtx` (including trailing-lsb-only
  glyphs that share the last advance), `name` (UTF-16BE and Mac latin1,
  best-record selection), `OS/2` (weight/width class, fsType, typo metrics,
  cap height), `post` (format 2.0 custom names, 3.0 none), `kern` format 0.
- **cmap** — best-subtable selection (platform 3/10 format 12, then 0/\*,
  then 3/1 format 4) and formats **12, 4, 6, 0**, including
  supplementary-plane code points, reverse glyph→code-point lookup and
  coverage statistics.
- **glyf outlines** — short and long `loca`; simple glyphs with flag
  run-length encoding and short/same coordinate deltas; composite glyphs
  with XY offsets and uniform / per-axis / 2×2 scales, with cycle and
  depth guards. Points come back as `{ x, y, onCurve }` contours.
- **SVG rendering** — correct quadratic handling: consecutive off-curve
  points imply an on-curve midpoint, contours may start off-curve; text
  layout applies advance widths and kern pairs, flips y, and emits a
  standalone SVG document with XML-escaped titles.
- **WOFF** — decoder (zlib inflate via `node:zlib`, sfnt reconstructed in
  memory) and an encoder for round-trips. WOFF2 is rejected with an
  explicit unsupported error.
- **Validation (`check`)** — missing required tables, checksum mismatches,
  `loca` monotonicity, cmap glyph IDs beyond `numGlyphs`, `hmtx` coverage,
  glyph bbox vs. outline points; errors vs. warnings, exit-code driven.

## Library use

```js
const fs = require('node:fs');
const { parseFont, renderText } = require('glyphforge');

const font = parseFont(fs.readFileSync('font.ttf'));
font.names.family;                    // 'DejaVu Sans'
font.glyphForCodePoint(0x41);         // glyph ID for 'A'
font.metrics(36);                     // { advanceWidth, leftSideBearing }
font.outline(36).contours;            // [[{ x, y, onCurve }, ...], ...]
font.kern(36, 57);                    // kern value for a glyph pair
font.validate();                      // { valid, errors, warnings }
renderText(font, 'Hello', { fontSize: 96 }); // standalone SVG string
```

See `examples/demo.js` and `examples/usage.txt`.

## Design decisions

- **Zero dependencies, CommonJS, `node:test`.** The point is understanding
  the format; a parser dependency would defeat it. Node's built-ins cover
  zlib, tests and CLI spawning.
- **Metadata eager, outlines lazy.** `parseFont` decodes the small tables
  up front; glyph outlines are read on demand, so inspecting a 6,253-glyph
  font doesn't decode 6,253 outlines.
- **A synthetic font builder instead of a binary fixture.** `src/builder.js`
  emits a valid, deterministic TTF (correct checksums and
  `checksumAdjustment`, cmap format 4 or 12, composite glyph, kern pairs).
  Tests and the demo run anywhere with no committed `.ttf`, and the builder
  doubles as executable documentation of the format.
- **Errors carry offsets.** Every bounds check raises `FontError` with the
  byte offset that failed, which is what you want when a font build breaks
  at 2 a.m.
- **Duck-typed renderer.** `src/svg.js` depends only on the font interface
  (`unitsPerEm`, `metrics`, `kern`, `outline`, …), not on the parser, so
  stages of the project stay independently coherent.

## Tests

```sh
npm test
```

49 tests on the built-in `node:test` runner: builder round-trips, cmap
formats 0/4/6/12 (including a supplementary-plane mapping and the
`idRangeOffset` glyph-array path), composite transforms and cycle
detection, implied-midpoint SVG curves, WOFF round-trips, checksum
corruption, truncation errors, kerning, name decoding, and the CLI via both
spawned processes and injected IO.

## Limitations

- No CFF outline decoding — `'OTTO'` fonts get full metadata, cmap and
  validation, but `outline()`/`render` raise a clear error.
- No hinting execution (bytecode is skipped), no GPOS kerning (the `kern`
  table only), no shaping/ligatures, no variable-font instancing.
- Composite glyphs using point-matching arguments are reported, not
  resolved. Standard Macintosh glyph names (`post` indices < 258) are
  reported as `null`.
- WOFF2 and TrueType Collections (`.ttc`) are explicitly unsupported.

## License

MIT — see `LICENSE`.
