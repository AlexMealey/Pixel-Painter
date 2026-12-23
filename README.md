# Pixel Painter

A pixel-art editor that installs as a PWA, works fully offline, and syncs and collaborates through a
self-hosted Docker server. Built for sprites and Minecraft texture packs.

## Status

| Phase | Scope | State |
|---|---|---|
| 1 | Offline editor + PWA (guest mode) | **done** |
| 2 | Server, invite-only auth (Argon2id + pepper, passkeys, TOTP), sync, edit log, Docker | **done** |
| 3 | Real-time collaboration, roles, comments, heatmap, timelapse, share links, admin panel | **done** |
| 4 | Animation, GIF/spritesheet/SVG/Aseprite, Minecraft templates, 3D preview, resource packs, templates, reference images | **done** |

## Layout

```
packages/core   document model (Yjs), tools/geometry, colour, import/quantise, palettes, animation,
                .pxp, GIF, spritesheet, SVG and Aseprite formats
packages/mc     Minecraft: box-UV models (skins, mobs), templates, pack formats, resource pack build/import
apps/web        React + Vite PWA (editor, project browser, sign-in, account, admin)
apps/server     Fastify + SQLite: auth, projects API, Yjs sync over WebSocket, edit log, snapshots
e2e/            Playwright tests: guest app on a static host, and the full app on the real server
```

Deploying, updating and restoring, the checks to run, and known bugs: [docs/MAINTAINING.md](docs/MAINTAINING.md).

## Develop

Requires Node 22+.

```bash
npm install
```

```bash
npm run dev
```

In a second terminal, the server (port 8080; the Vite dev server proxies `/api` and `/ws` to it):

```bash
PUBLIC_ORIGIN=http://localhost:5173 npm run dev -w @pp/server
```

On first start the server log prints a one-time link to create the admin account. Development data
(SQLite database and a generated development pepper) goes in `apps/server/data/`.

```bash
npm test
```

```bash
npm run e2e
```

`npm test` runs the core unit tests and the server integration tests (HTTP + WebSocket against an
in-memory database). `npm run e2e` builds everything and runs Chromium headless against two targets: the
guest app under `vite preview` (port 4173, no API) and the full app on the built server (port 8090,
fresh data in `e2e/.data`, virtual passkey authenticator). First run: `npx playwright install chromium`.

## Deploy with Docker

One container serves the app, the API and the sync WebSocket on port 8080, storing everything in the
`/data` volume. It is meant to sit behind your own reverse proxy, which handles HTTPS.

1. Create the pepper (a server-wide secret mixed into every password hash, kept out of the database):

   ```bash
   mkdir -p secrets && openssl rand -base64 48 > secrets/pepper.txt && sudo chown 1000:1000 secrets/pepper.txt && chmod 400 secrets/pepper.txt
   ```

   Back it up somewhere other than the data volume. Without it no password can be checked; a leaked
   database without it is much harder to crack.
2. In `docker-compose.yml`, set `PUBLIC_ORIGIN` to the exact address people use (for example
   `https://pixels.example.com`). Passkeys, cookies and the cross-site request checks all depend on it.
3. Start it and open the setup link from the log to create the admin account:

   ```bash
   docker compose up -d --build
   ```

   ```bash
   docker compose logs pixel-painter
   ```

4. Invite people from **Admin**: each invite is a single-use code (or link) that expires.

| Variable | Default | Purpose |
|---|---|---|
| `PUBLIC_ORIGIN` | `http://localhost:8080` | Public address (scheme + host). Must match what browsers use. |
| `PEPPER_FILE` / `PEPPER` | (required in production) | Password pepper, from a Docker secret file or the environment. |
| `TRUST_PROXY` | off | `1` (hop count), `true`, or proxy IPs/CIDRs, so client IPs come from `X-Forwarded-For`. |
| `BREACH_CHECK` | `online` | `off` disables the Have I Been Pwned check (only 5 characters of a SHA-1 hash are sent). |
| `SETUP_TOKEN` | random | Fixed first-run setup token instead of a generated one. |
| `SESSION_DAYS` | `30` | Sign-in lifetime, extended while in use. |
| `MAX_CANVAS` | `512` | Largest canvas side. |
| `RATE_LIMIT` | `600` | Requests of any kind per IP per minute. |
| `AUTH_RATE_LIMIT` | `10` | Sign-in/registration requests per IP per minute. |
| `DEFAULT_QUOTA_MB` | `500` | Storage each user may use for projects they own (`0` = unlimited). Can be changed later on the admin page. |

The image runs as a non-root user and works with a read-only root filesystem and all capabilities
dropped (the compose file sets this up).

**Backups**: the admin page (Storage & backups) makes a consistent, compressed copy of the database on
demand or on a schedule, into `/data/backups/`, keeping the number you choose; each can be downloaded.
Keep a copy of the pepper with them: without it no password can be checked after a restore. To restore,
stop the container, replace `/data/pixel-painter.db` with the unzipped backup (and delete any
`pixel-painter.db-wal`/`-shm` files next to it), then start it again.

### Reverse proxy

The proxy must pass WebSocket upgrades for `/ws/` and the original host and scheme.

Caddy:

```
pixels.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

nginx:

```
server {
    listen 443 ssl http2;
    server_name pixels.example.com;
    # ssl_certificate ... ;
    client_max_body_size 8m;
    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 1h;
    }
}
# in the http block:
map $http_upgrade $connection_upgrade { default upgrade; '' close; }
```

## Isometric drawings

- **Isometric grid** (View menu, or Shift+I): a 2:1 grid, the usual pixel-art angle, whose lines step along the
  pixels. Set the tile size and offset under Settings → This drawing, or tick it when creating a drawing. It
  is saved with the drawing (and in `.pxp` files), so collaborators see the same grid. It is never exported.
- **Shift with the Line tool** follows the grid in even 2-pixel steps, and also snaps to horizontal and vertical.
- **Isometric box** (Shift+B): drag over tiles to draw a box standing on them, or a flat tile with height 0.
  Filled boxes get a lighter top and two darker sides.

## Painting on the 3D model

Skins, mobs and blocks can be edited on the flat map or directly on the model; both show the same drawing.

- **View**: 2D, Split or 3D (keys 1, 2 and 3), and full screen (Shift+F, Esc to leave) with just the tools and colours.
- **Paint** with the pencil, eraser, shade, dither, bucket, replace and eyedropper. A stroke can run over an edge of
  the model; the brush and the bucket never spill onto an unrelated part of the texture. Shapes, selections and Move
  work on the map.
- **Turn** the model by dragging beside it, with the middle button or with Space held (Shift moves it instead). The
  wheel zooms. On a touch screen, two fingers turn and zoom.
- **Body / Outer** chooses what you paint: the outer layer fades while you paint the body under it. **Parts** can be
  hidden to reach the insides of arms and legs, and **Mirror on model** paints both sides at once, also from the map.
- **3D model** in the Minecraft panel gives any drawing of the right size a model, for example an imported skin.

## Resolutions, outline view and the Hand

- **Hand** (H) is selected when a drawing opens: drag to move the canvas or turn the 3D model without painting. B picks the pencil.
- **Resolution** in New drawing → Minecraft offers larger versions of each asset. The model, labels and mirroring follow, also
  when an existing drawing is scaled with Canvas size → Scale artwork. The shape in the game doesn't change, only the detail.

  | Asset | Sizes | In the game |
  | --- | --- | --- |
  | Capes, cape + elytra | 64×32 to 512×256 | above 64×32 a cape mod is needed |
  | Skins | 64×64, 128×128 | 128×128 is for Bedrock; Java needs a mod |
  | Blocks, items, creeper, paintings | 1× to 8× (creeper and paintings 4×) | through a resource pack |

- **Slim and classic skins**: importing a skin image picks the matching 3D model, and **Convert to slim/classic arms** in the
  Minecraft panel redraws the arms and sleeves in every layer and frame as one undo step.
- **Resource pack**: tick the drawings to include. A cape can become the elytra (no mod needed; the path follows the chosen
  version), a cape for the CapeChanger mod, or both. Separate several paths for one drawing with a space.
- **Show only the used areas** (Shift+O, on by default) hides the parts of the canvas that a skin, cape or mob doesn't use and
  keeps every tool out of them. The file keeps its full size.

## What works in Phase 4

- **Animation**: a timeline under the canvas with frame thumbnails; add, duplicate, reorder and delete
  frames; a duration per frame (or for all); playback (P); previous/next frame (, and .); onion skin (O)
  showing the previous frame in red and the next in blue. Frame changes are undoable and sync live.
- **Export** (Ctrl+E): PNG of the current frame at 1–32×, animated GIF (looping, transparency), spritesheet
  (row, column or grid, spacing, scale, optional Aseprite-style JSON in a zip), pixel-perfect SVG, and
  Aseprite files with layers, frames and timing.
- **Aseprite files open as drawings** (File → Open, the project list, drag and drop, and the installed app's
  file handler): RGBA, grayscale and indexed files, linked cels, cel opacity, groups flattened into their layers.
- **Minecraft templates** (New drawing → Minecraft): blocks and HD blocks (32–128), items, particles,
  player skins (classic and slim, with the outer layer), cape, creeper and paintings. Skins and mobs get a
  colour-coded UV guide layer (a locked reference layer that is never exported) and face labels on the
  canvas (Shift+L).
- **3D preview** in the Minecraft panel: skins and mobs as their real model (outer layer on or off), and block
  textures as a cube whose top and bottom can come from other drawings. It turns with the mouse or a finger
  and updates while you draw; it also opens large (see above). It uses CSS 3D, so it needs no WebGL and works offline.
- **Resource packs** (Resource pack button in the project, or from the editor): choose the Minecraft version
  (pack format, or type your own number), description and icon, and give drawings texture paths such as
  `block/stone`. Drawings with several frames become animated textures (`.png.mcmeta` timing in game
  ticks). Building checks paths and sizes, then saves a `.zip` for the `resourcepacks` folder. On another
  device, drawings that were never opened there are fetched from the server. Pack settings are shared with
  the project's members.
- **Import from a pack or the game's `.jar`**: lists every texture inside (vanilla or modded namespaces),
  and the ones you pick become drawings already linked to their paths, animated ones with their frames.
  No Minecraft assets ship with the app.
- **Your templates**: “Use as template” on any drawing offers it under New drawing → My templates, for
  everyone in the project.
- **Reference image** panel: a picture next to the canvas (fit or 1–8×, sharp or smooth) to pick colours
  from. Click for the primary colour, Shift-click for the secondary. It stays on the device.

## What works in Phase 3

- **Sharing**: a project's owner adds other accounts by username as **editors** or **viewers**, changes their
  role or removes them; members can leave. Changes reach open drawings immediately (a viewer's editor becomes
  read-only; someone removed is sent back to their projects).
- **Live presence**: everyone with a drawing open sees the others' cursors, with their name, colour and
  current paint colour, and badges for who is there. The server stamps each cursor with the real account,
  so nobody can show up as someone else.
- **Comments**: the comment tool (C) marks a pixel area; threads have replies, can be resolved and reopened,
  and appear for everyone at once. Viewers can comment too.
- **Edit heatmap** (View menu): how often each pixel was changed, or who changed it last, for everyone or one
  person, from the server's edit log.
- **Timelapse** (File menu): replays every stored change of a drawing, stroke by stroke, with a scrubber.
- **Public links**: editors can make revocable read-only links to a drawing (`/s/…`) that work without an
  account, with a PNG download at any scale and a view counter. Links are stored hashed and pages are marked
  `noindex`.
- **Admin page** tabs: invites; users (password reset links, sign out everywhere, remove 2FA and passkeys,
  admin rights, per-user storage limits with usage, disable, delete with typed confirmation); the activity
  log with filters; storage use, free disk, settings and backups.
- **Storage limits**: new drawings, edits and saved versions are refused once an owner is over their limit
  (shown to collaborators as a clear message; the change is rolled back and the server's copy reloaded).

## What works in Phase 2

- **Accounts are invite-only.** The admin is created through a one-time setup link printed in the log;
  after that, accounts can only be made with admin-issued invite codes (single-use, expiring, stored hashed).
- **Passwords**: Argon2id with a random salt per user, over an HMAC of the password with the server's pepper.
  Minimum 12 characters, breached passwords refused, same error for unknown users and wrong passwords,
  lockout after repeated failures (per account and per IP), rate limits.
- **Passkeys** (sign in without a username or password), **two-factor codes** with recovery codes,
  a list of signed-in devices that can be signed out, and password changes that sign out other devices.
- **Sessions**: random tokens stored hashed, `HttpOnly`/`SameSite=Strict` cookies (`__Host-` and `Secure`
  over HTTPS), Origin + custom-header checks against cross-site requests, strict Content Security Policy.
- **Sync**: projects, folders and drawings sync to the account; drawings edit live between devices. Work
  done offline is queued on the device (it survives reloads) and merges on reconnect. Projects can be kept
  on one device only. Guest projects stay separate and can be copied into the account.
- **Edit log**: the server records who changed what, when (and whether it was made offline), on which
  layer and where, per stroke. Versions are saved automatically and can be restored as a new change.
- **Admin page**: invites and users (disable/enable). Extended in Phase 3.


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
- The 3D preview is CSS 3D transforms over box-UV models (`packages/mc/src/models.ts`) rather than three.js
  or skinview3d. The same model data drives the UV guide layer, the face labels and the preview, so they
  can't disagree, and the app stays small and works without WebGL.
- Pack formats come from a table in `packages/mc/src/versions.ts`. Values for the newest releases
  (26.x) are unconfirmed, which is why the pack dialog also accepts a format number typed by hand.
- GIF (LZW, median-cut quantising) and Aseprite reading/writing are implemented in `packages/core` from the
  format specs, with no extra dependencies. The browser tests decode our GIFs with Chromium's own decoder.
