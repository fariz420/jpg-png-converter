# PixelFlip — PNG ⇄ JPG converter

A fast, dependency-free image converter that runs **entirely in the browser**.
Drop PNGs and JPGs; each file is converted in the opposite direction, and nothing
is ever uploaded to a server.

## Run it

No build step, no dependencies. Either:

```bash
# open directly
xdg-open index.html

# or serve it locally
python3 -m http.server 8000
# then visit http://localhost:8000
```

Deploying is just copying the folder to any static host (GitHub Pages, Netlify,
Vercel, nginx, …).

## Features

- **Both directions** — PNG → JPG and JPG → PNG, auto-detected per file.
- **Batch conversion** — drop or select many images at once, mixed types are fine.
- **Drag & drop, file picker, or paste** (`Ctrl`/`Cmd` + `V`).
- **JPG quality slider** (40–100%) with live re-encoding from the original file.
- **Transparency handling** — pick/choose a background colour used when flattening
  PNGs into JPEGs.
- **Before/after sizes** with a percentage delta for every file.
- **Download all as ZIP** — a tiny built-in ZIP writer (stored/deflated not needed,
  images are already compressed), no external library.
- **100% private** — images are decoded and encoded with `<canvas>` locally.
- Responsive, keyboard accessible, and works offline after the page loads.

## Project layout

```
index.html   markup and inline SVG icons
style.css    design system, layout, responsive rules
app.js       decoding, conversion queue, ZIP writer, UI behaviour
```

## Browser support

Modern Chrome, Edge, Firefox, and Safari. Requires Canvas 2D, `toBlob`,
object URLs, and `createImageBitmap` (with an `<img>` fallback).

## Notes

- JPEG has no alpha channel, so transparent pixels are composited onto the chosen
  background colour (white by default).
- PNG → JPG almost always shrinks photos; JPG → PNG is lossless but usually
  produces a larger file. The UI labels this so it isn't surprising.
