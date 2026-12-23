# GlyphForge

Zero-dependency TrueType/OpenType/WOFF font inspector and glyph renderer
for Node.js >= 18.

```sh
node src/cli.js demo                 # synthetic font, built in memory
node src/cli.js info font.ttf        # metadata, coverage, checksums
node src/cli.js glyph font.ttf Ä     # outline, metrics, components
node src/cli.js render font.ttf "Hello" --size 96 --out hello.svg
node src/cli.js check font.ttf       # exit 0 valid / 1 invalid, for CI
```

Hand-rolled sfnt, `cmap` (formats 0/4/6/12), `glyf` outlines, composite
glyphs, kerning and WOFF decode/encode — no dependencies. A deterministic
synthetic font builder powers the demo. Limitations: no CFF outline
decoding, no hinting execution, no GPOS kerning, no WOFF2.

## License

MIT — see `LICENSE`.
