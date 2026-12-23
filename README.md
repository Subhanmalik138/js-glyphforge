# GlyphForge

Zero-dependency TrueType/OpenType/WOFF font inspector and glyph renderer
for Node.js >= 18, built up in stages.

So far: sfnt container parsing with checksum verification, metadata tables,
`cmap` formats 0/4/6/12, TrueType `glyf` outlines (simple and composite
glyphs via short/long `loca`), and SVG rendering with correct quadratic
curve handling, kerning-aware text layout and y-flip.

## License

MIT — see `LICENSE`.
