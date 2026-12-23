# GlyphForge

Zero-dependency TrueType/OpenType/WOFF font inspector and glyph renderer
for Node.js >= 18, built up in stages.

So far: sfnt container parsing with checksum verification, the metadata
tables (`head`, `maxp`, `hhea`, `hmtx`, `name`, `OS/2`, `post`, `kern`),
and `cmap` formats 0, 4, 6 and 12 with best-subtable selection, reverse
lookup and coverage statistics.

## License

MIT — see `LICENSE`.
