# GlyphForge

Zero-dependency TrueType/OpenType/WOFF font inspector and glyph renderer
for Node.js >= 18, built up in stages.

This stage: the sfnt container core — bounds-checked big-endian reader,
offset table and table directory parsing, and table/whole-font checksum
verification. Errors carry byte offsets.

## License

MIT — see `LICENSE`.
