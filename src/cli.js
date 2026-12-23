#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const { FontError } = require('./errors');
const { parseFont } = require('./font');
const { buildSyntheticFont } = require('./builder');
const { renderText, glyphToPath } = require('./svg');

/**
 * glyphforge CLI.
 * Exit codes: 0 ok, 1 check failed / font error, 2 usage error.
 * `main(argv, io)` is exported with injectable io for tests.
 */

const USAGE = `glyphforge — TrueType/OpenType/WOFF font inspector & glyph renderer

Usage:
  glyphforge info   <font|-> [--json]
  glyphforge tables <font|->
  glyphforge glyph  <font|-> <char|U+XXXX|gid:N> [--json]
  glyphforge render <font|-> <text> [--size N] [--out file.svg]
  glyphforge check  <font|-> [--json]
  glyphforge demo   [--out file.svg]

<font> is a .ttf/.otf/.woff path, or '-' to read from stdin.
Exit codes: 0 ok, 1 check failed or font error, 2 usage error.
`;

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') flags.json = true;
    else if (arg === '--size') flags.size = Number(argv[++i]);
    else if (arg === '--out') flags.out = argv[++i];
    else if (arg.startsWith('--')) throw new Error(`unknown flag ${arg}`);
    else positional.push(arg);
  }
  return { positional, flags };
}

function formatCodePoint(cp) {
  return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
}

function printInfo(font, io, json) {
  const summary = font.summary();
  if (json) {
    io.stdout(`${JSON.stringify(summary, null, 2)}\n`);
    return;
  }
  const rows = [
    ['Family', summary.family],
    ['Subfamily', summary.subfamily],
    ['Full name', summary.fullName],
    ['PostScript name', summary.postScriptName],
    ['Version', summary.version],
    ['Designer', summary.designer],
    ['Flavor', `${summary.flavor} (${summary.sourceFormat})`],
    ['Units per em', summary.unitsPerEm],
    ['Glyphs', summary.numGlyphs],
    ['Tables', summary.numTables],
    ['Ascender / descender / line gap', `${summary.ascender} / ${summary.descender} / ${summary.lineGap}`],
    ['Weight / width class', `${summary.weightClass ?? 'n/a'} / ${summary.widthClass ?? 'n/a'}`],
    ['Cap height', summary.capHeight ?? 'n/a'],
  ];
  if (summary.cmap) {
    rows.push(
      ['cmap', `platform ${summary.cmap.platformId}/${summary.cmap.encodingId}, format ${summary.cmap.format}`],
      ['Mapped code points', summary.cmap.mappedCodePoints],
      ['Code point range', `${formatCodePoint(summary.cmap.minCodePoint)} .. ${formatCodePoint(summary.cmap.maxCodePoint)}`],
    );
  }
  rows.push(
    ['Table checksums', summary.checksumsOk ? 'ok' : 'MISMATCH'],
    ['Whole-font checksum', summary.wholeFontChecksumOk ? 'ok (0xB1B0AFBA)' : 'not 0xB1B0AFBA'],
  );
  const width = Math.max(...rows.map(([label]) => label.length));
  for (const [label, value] of rows) {
    if (value === null || value === undefined) continue;
    io.stdout(`${label.padEnd(width)}  ${value}\n`);
  }
}

function resolveGlyph(font, spec) {
  if (/^gid:\d+$/.test(spec)) return { gid: Number(spec.slice(4)), codePoint: null };
  const unicode = /^U\+([0-9a-fA-F]{1,6})$/.exec(spec);
  if (unicode) {
    const codePoint = parseInt(unicode[1], 16);
    return { gid: font.glyphForCodePoint(codePoint), codePoint };
  }
  const chars = [...spec];
  if (chars.length === 1) {
    const codePoint = chars[0].codePointAt(0);
    return { gid: font.glyphForCodePoint(codePoint), codePoint };
  }
  throw new Error(`cannot interpret glyph spec '${spec}' (use a character, U+XXXX, or gid:N)`);
}

function printGlyph(font, spec, io, json) {
  const { gid, codePoint } = resolveGlyph(font, spec);
  const metrics = font.metrics(gid);
  const outline = font.outline(gid);
  const pointCount = outline.contours.reduce((sum, c) => sum + c.length, 0);
  const result = {
    gid,
    codePoint,
    name: font.glyphName(gid),
    advanceWidth: metrics.advanceWidth,
    leftSideBearing: metrics.leftSideBearing,
    empty: outline.empty,
    composite: outline.composite,
    components: outline.components ?? null,
    bbox: outline.bbox,
    contours: outline.contours.length,
    points: pointCount,
    codePoints: font.codePointsForGlyph(gid),
    path: outline.empty ? '' : glyphToPath(outline.contours, (p) => ({ x: p.x, y: -p.y })),
  };
  if (json) {
    io.stdout(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  io.stdout(`Glyph ${gid}${result.name ? ` (${result.name})` : ''}` +
    `${codePoint !== null ? ` for ${formatCodePoint(codePoint)}` : ''}\n`);
  io.stdout(`  advance width     ${result.advanceWidth}\n`);
  io.stdout(`  left side bearing ${result.leftSideBearing}\n`);
  io.stdout(`  empty             ${result.empty}\n`);
  io.stdout(`  composite         ${result.composite}\n`);
  if (result.components) {
    for (const c of result.components) {
      io.stdout(`    component gid ${c.gid} at (${c.dx}, ${c.dy}) matrix [${c.matrix.join(', ')}]\n`);
    }
  }
  if (result.bbox) {
    io.stdout(`  bbox              x ${result.bbox.xMin}..${result.bbox.xMax}, y ${result.bbox.yMin}..${result.bbox.yMax}\n`);
  }
  io.stdout(`  contours / points ${result.contours} / ${result.points}\n`);
  if (result.codePoints.length) {
    io.stdout(`  code points       ${result.codePoints.map(formatCodePoint).join(' ')}\n`);
  }
  if (result.path) io.stdout(`  path (y-flipped)  ${result.path}\n`);
}

function printCheck(font, io, json) {
  const report = font.validate();
  if (json) {
    io.stdout(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    for (const error of report.errors) io.stdout(`error:   ${error}\n`);
    for (const warning of report.warnings) io.stdout(`warning: ${warning}\n`);
    io.stdout(report.valid ? 'check: OK\n' : 'check: FAILED\n');
  }
  return report.valid ? 0 : 1;
}

function main(argv, io = {}) {
  const out = io.stdout ?? ((s) => process.stdout.write(s));
  const err = io.stderr ?? ((s) => process.stderr.write(s));
  const wrappedIo = { stdout: out, stderr: err };
  const readInput = io.readInput ?? ((path) => (path === '-' ? fs.readFileSync(0) : fs.readFileSync(path)));
  const writeFile = io.writeFile ?? ((path, contents) => fs.writeFileSync(path, contents));

  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    err(`${error.message}\n\n${USAGE}`);
    return 2;
  }
  const [command, ...rest] = parsed.positional;
  const { flags } = parsed;

  try {
    switch (command) {
      case 'demo': {
        const font = parseFont(buildSyntheticFont());
        out('GlyphForge demo — synthetic font built in memory, no file needed.\n\n');
        printInfo(font, wrappedIo, flags.json);
        out('\n');
        printGlyph(font, 'Ä', wrappedIo, false);
        const svg = renderText(font, 'AÄO', { fontSize: flags.size ?? 120 });
        if (flags.out) {
          writeFile(flags.out, svg);
          out(`\nRendered 'AÄO' to ${flags.out}\n`);
        } else {
          out(`\nSVG render of 'AÄO':\n${svg}`);
        }
        return printCheck(font, wrappedIo, false);
      }
      case 'info':
      case 'tables':
      case 'glyph':
      case 'render':
      case 'check': {
        const [fontPath, arg] = rest;
        if (!fontPath || ((command === 'glyph' || command === 'render') && arg === undefined)) {
          err(USAGE);
          return 2;
        }
        const font = parseFont(readInput(fontPath));
        if (command === 'info') {
          printInfo(font, wrappedIo, flags.json);
          return 0;
        }
        if (command === 'tables') {
          const checksums = new Map(font.tableChecksums.map((c) => [c.tag, c]));
          out(`${'tag'.padEnd(6)}${'offset'.padStart(10)}${'length'.padStart(10)}  checksum\n`);
          for (const entry of [...font.tables.values()].sort((a, b) => (a.tag < b.tag ? -1 : 1))) {
            const check = checksums.get(entry.tag);
            out(
              `${entry.tag.padEnd(6)}${String(entry.offset).padStart(10)}` +
              `${String(entry.length).padStart(10)}  ` +
              `0x${entry.checksum.toString(16).padStart(8, '0')} ${check?.ok ? 'ok' : 'MISMATCH'}\n`,
            );
          }
          return 0;
        }
        if (command === 'glyph') {
          printGlyph(font, arg, wrappedIo, flags.json);
          return 0;
        }
        if (command === 'render') {
          const svg = renderText(font, arg, { fontSize: flags.size ?? 100 });
          if (flags.out) {
            writeFile(flags.out, svg);
            out(`Wrote ${flags.out}\n`);
          } else {
            out(svg);
          }
          return 0;
        }
        return printCheck(font, wrappedIo, flags.json); // check
      }
      case undefined:
      case 'help':
      case '--help':
        out(USAGE);
        return command === undefined ? 2 : 0;
      default:
        err(`unknown command '${command}'\n\n${USAGE}`);
        return 2;
    }
  } catch (error) {
    if (error instanceof FontError) {
      err(`font error: ${error.message}\n`);
      return 1;
    }
    if (error && error.code === 'ENOENT') {
      err(`error: cannot read '${error.path}'\n`);
      return 1;
    }
    err(`error: ${error.message}\n`);
    return 1;
  }
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = { main, USAGE };
