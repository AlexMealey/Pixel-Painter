# Pixel Painter

A pixel-art editor that installs as a PWA, works fully offline, and (in later phases) syncs and
collaborates through a self-hosted Docker server. Built for sprites and Minecraft texture packs.

## Status

| Phase | Scope | State |
|---|---|---|
| 1 | Offline editor + PWA (guest mode) | **done** |
| 2 | Server, invite-only auth (Argon2id + pepper, passkeys, TOTP), sync, edit log, Docker | planned |
| 3 | Real-time collaboration, roles, comments, heatmap, timelapse, admin panel | planned |
| 4 | Minecraft presets/templates + pack export, animation, GIF/spritesheet/SVG/Aseprite | planned |

## Layout

```
packages/core   document model (Yjs), tools/geometry, colour, import/quantise, palettes, .pxp format
apps/web        React + Vite PWA (editor, project browser, login page)
e2e/            Playwright tests (run against the production build + service worker)
```

## Develop

Requires Node 22+.

```bash
npm install
```

```bash
npm run dev
```

```bash
npm test
```

```bash
npm run e2e
```

`npm run e2e` builds the app, serves it with `vite preview` on port 4173 and runs Chromium headless
(first run: `npx playwright install chromium`).

## What works in Phase 1

- **Login page** with *Continue as guest*. Guest mode is offline-only; nothing is uploaded.
- **Projects → folders → drawings**, stored in IndexedDB, with thumbnails.
- **Tools**: pencil (pixel-perfect, sizes, round/square), eraser, line, rectangle, ellipse (filled/outline),
  bucket (contiguous/global, tolerance), gradient (stepped + dithered), dither brush, shade (lighten/darken
  with hue shift), colour replace, eyedropper, rectangle/lasso/magic-wand selection with move, cut/copy/paste,
  flip and rotate, mirror drawing (H/V), wrap-around drawing for seamless tiles.
- **Colour**: HSV wheel, hex + alpha, primary/secondary, last N colours (configurable), built-in and custom
  palettes, import/export `.gpl`, `.pal`, `.hex`.
- **Layers**: add, duplicate, reorder, merge down, opacity, hide, lock, reference/tracing layers (never exported).
- **Canvas size** at any time: 9-point anchor (e.g. 8×8 → 8×32 growing down), scale artwork, crop to
  content/selection, quick sizes.
- **Image import** (menu, drag-drop or paste): fit to canvas / preset / custom size, fit/fill/stretch,
  average/nearest/bilinear, reduce to N colours or map to a palette with ordered or Floyd–Steinberg
  dithering, as a normal or reference layer.
- **Files**: Ctrl+S saves `.pxp` to a real file (File System Access API in Chromium / installed PWA; download
  elsewhere), open `.pxp`, the installed app opens `.pxp` files from the OS, PNG export at 1×–32×.
- **Undo/redo** per user, persisted across reloads; written so it never overwrites a collaborator's later edits.
- **Input**: rebindable keys with a cheat sheet (`?`), middle-drag / Space+drag pan, wheel zoom, Alt+click
  pick, Shift constraints, Ctrl+Shift draw-from-centre, right-click secondary colour.
- **Tablet** (Settings → Drawing tablet): pressure → size or dither density, pen eraser end, barrel button
  action, palm rejection, two-finger pan/pinch and two-finger-tap undo.
- **PWA**: installable, precached app shell, update prompt; works offline after the first visit.

## Design notes

- Each drawing is a Yjs document. Pixels live in per-layer/frame maps keyed by **absolute** coordinates and the
  canvas is a window onto them, so growing the canvas never re-keys pixels. That keeps concurrent edits and
  undo valid across resizes and is what Phase 2/3 sync builds on.
- Undo stores before/after values per pixel and only reverts pixels that still hold this user's value.
