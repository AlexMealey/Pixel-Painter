# Maintaining Pixel Painter

How to deploy and update the server, what to check before and after a change, and the known bugs and
limitations. The [README](../README.md) describes the features and the configuration variables.

- [Deploy](#deploy)
- [Update, roll back, restore](#update-roll-back-restore)
- [Checks](#checks)
- [Bugs and limitations](#bugs-and-limitations)

## Deploy

You need a Linux host with Docker and Docker Compose, a domain name pointing at it, and a reverse proxy
that serves HTTPS (Caddy or nginx; examples are in the README). Passkeys, the installable app and the
offline cache all need HTTPS. They also work on `http://localhost`, but not on plain HTTP anywhere else.

1. Get the code on the server:

   ```bash
   git clone <your repository URL> pixel-painter && cd pixel-painter
   ```

2. Create the pepper. It is a server-wide secret mixed into every password hash, and it never goes in the
   database:

   ```bash
   mkdir -p secrets && openssl rand -base64 48 > secrets/pepper.txt && sudo chown 1000:1000 secrets/pepper.txt && chmod 400 secrets/pepper.txt
   ```

   Keep a copy somewhere other than this server, such as a password manager.
   - **Never change it.** With a different pepper, no existing password can be checked.
   - Passkeys still work without it.
   - The server refuses to start if the pepper is shorter than 32 characters.

3. Edit `docker-compose.yml`:
   - `PUBLIC_ORIGIN`: the exact address people type, for example `https://pixels.example.com`, with no
     trailing slash. Cookies, passkeys and the cross-site request checks are tied to it.
   - `TRUST_PROXY`: the number of proxies in front of the container. Usually `1`.
   - Optional: `DEFAULT_QUOTA_MB` and `BREACH_CHECK`.

4. Build and start:

   ```bash
   docker compose up -d --build
   ```

5. Create the admin account. The log prints a one-time link (`/setup#<token>`). Open it through the
   public address, not `localhost`, so that a passkey added later is registered for the right site.

   ```bash
   docker compose logs pixel-painter | grep -i setup
   ```

6. Set up the reverse proxy for the domain. It must pass WebSocket upgrades: the sync and live cursors
   use `/ws/`.

7. Do the [after-deploy checks](#after-a-deploy).

8. Invite people from **Admin → Invites**. Each code works once and expires.

9. Turn on scheduled backups in **Admin → Storage & backups**. Backups are written to `/data/backups/`
   inside the volume. Copy them off the host too, for example:

   ```bash
   docker compose cp pixel-painter:/data/backups ./backups-copy
   ```

### Firewall

The compose file publishes the container on `127.0.0.1:8080` only, so it is reachable just through the
proxy on the same host. Open 80 and 443 for the proxy and nothing else.

## Update, roll back, restore

### Update

1. Make a backup first: **Admin → Storage & backups → Back up now**. Database changes are applied
   automatically when the new version starts, and they only go forward.

2. Tag the running image, so you can go back to it:

   ```bash
   docker tag pixel-painter:latest pixel-painter:previous
   ```

3. Get the new code, rebuild and restart:

   ```bash
   git pull && docker compose up -d --build
   ```

4. Check the log and the health endpoint:

   ```bash
   docker compose logs --tail 50 pixel-painter
   ```

   ```bash
   curl -s http://127.0.0.1:8080/api/health
   ```

Open copies of the app show a "A new version is available" bar with a **Reload** button. Until people
reload, they keep running the old version.

### Roll back

If the new version added a database change, the old code may not run against the updated database.
In that case restore the backup from step 1 as well (next section). Then:

```bash
docker tag pixel-painter:previous pixel-painter:latest && docker compose up -d --no-build
```

### Restore a backup

1. Stop the server:

   ```bash
   docker compose stop pixel-painter
   ```

2. Unzip the backup and copy it over `/data/pixel-painter.db` in the volume, for example from a
   temporary container:

   ```bash
   docker run --rm -v pixel-painter_pp-data:/data -v "$PWD":/in alpine sh -c 'cp /in/pixel-painter.db /data/pixel-painter.db && rm -f /data/pixel-painter.db-wal /data/pixel-painter.db-shm && chown 1000:1000 /data/pixel-painter.db'
   ```

   The volume is named `<compose project>_pp-data`. `docker volume ls` shows the exact name.

3. Start the server again:

   ```bash
   docker compose start pixel-painter
   ```

The pepper must be the same one that was in use when the backup was made.

Drawings people edited on their own devices after the backup are not lost. When those devices
reconnect, they send their copies back and the edits merge in.

## Checks

### Before every commit

```bash
npm run typecheck
```

```bash
npm test
```

```bash
npm run e2e
```

- `npm test`: unit and server integration tests. These cover drawing tools, file formats, Minecraft
  layouts and packs, passwords, permissions, sync and the edit log.
- `npm run e2e`: builds the app and runs Chromium against the guest app and against the real server.
  The first time, install the browser with `npx playwright install chromium`.
- A failing browser test leaves a page snapshot and a trace in `test-results/`. To open a trace:

  ```bash
  npx playwright show-trace test-results/<test folder>/trace.zip
  ```

### Before a release

1. Run everything in [Before every commit](#before-every-commit).

2. Run the Docker smoke test:

   ```bash
   scripts/smoke-test.sh
   ```

   It builds the image and starts it the way production runs it: read-only filesystem, no Linux
   capabilities, a fresh volume. Then it checks:
   - health and the first-run setup;
   - the project, settings, drawing and drawing-state APIs;
   - that writes without a session are refused;
   - the app page and the PWA manifest;
   - that the server log has no errors.

   It removes its container and volume afterwards; the image stays tagged `pixel-painter:smoke`.

3. Check for vulnerable dependencies:

   ```bash
   npm audit --omit=dev
   ```

4. If anything around saving, sync or the database changed: make a backup on a copy of production data,
   restore it with the steps above, and open a few drawings.

### After a deploy

Use the real address, through the proxy:

- [ ] `https://<your domain>/api/health` returns `{"ok":true}`.
- [ ] Sign in with a password, and with a passkey.
- [ ] Open a drawing in two browsers signed in as different members. Drawing in one shows up in the
      other within a second, with the other person's cursor. If it doesn't, the proxy is not passing
      WebSocket upgrades.
- [ ] Install the app (the browser's install button). Close it, go offline, and open it again: the
      project list and a drawing still open.
- [ ] Make an edit offline, reconnect, and check **History & versions** (clock button in the editor) shows the edit with an *offline* badge.
- [ ] **Admin → Activity log** shows your sign-ins with real client IPs, not the proxy's. If not, fix
      `TRUST_PROXY`.
- [ ] **Admin → Storage & backups → Back up now** finishes, and the backup downloads.

### Manual checks the tests don't cover

The browser tests run only in desktop Chromium, so check these by hand after changes to the related
features:

- [ ] **Firefox and Safari:** open, draw, save. Saving falls back to downloads there, because those
      browsers have no file system access API.
- [ ] **A real pen tablet:** pressure, the eraser end and palm rejection, with tablet support on.
      Also check the pen draws like a mouse with it off.
- [ ] **Touch** (Settings → Touch gestures): a two-finger pan, a pinch zoom, and a two-finger tap to undo.
- [ ] **3D painting** (a skin, key 3): paint, turn and zoom with a mouse in Firefox and Safari, with a finger, and with a
      pen. The outlined pixel must be the one under the pointer. Also try full screen on a phone or tablet.
- [ ] **HD textures in the game:** load a cape + elytra file and check that the wings' outside and inside aren't swapped (their
      layout comes from cape-editor sites, not from Mojang), and a 128×64 creeper in a resource pack.
- [ ] **Capes in a resource pack:** build one with a cape + elytra set to “Cape and elytra”. The elytra should change in the normal game,
      the cape only with the CapeChanger mod (its file is `assets/capechanger/cape.png`, from the mod's page).
- [ ] **Hand and outline:** on a tablet, drag with one finger, pinch with two, then paint a cape with the outline on.
- [ ] **Minecraft:**
  - Build a resource pack and load it in the game.
  - Check a block, a skin and an animated texture.
  - Check the game doesn't call the pack incompatible. If it does, set the format in the pack
    dialog (Minecraft version → Other) and correct `packages/mc/src/versions.ts`.
- [ ] **Aseprite:** open an exported `.aseprite` in Aseprite itself, and open a file saved by Aseprite
      that has layers, frames and a group.
- [ ] **GIF:** an exported GIF plays at the right speed in a browser and in an image viewer.

## Bugs and limitations

### Known bugs and limitations

| Area | Issue | Notes / workaround |
|---|---|---|
| Sync | If the server refuses an edit (the user lost edit rights, or the edit was invalid), the drawing's local copy on that device is reset to the server's. | Unsynced edits on that device are lost for that drawing. Limitation of Yjs: after a refused update, later updates from that client can't apply. |
| Minecraft | `pack_format` values for 26.x are unconfirmed. | The pack dialog accepts a typed format number. |
| Minecraft | Packs have not been loaded in the game yet. | See [Manual checks the tests don't cover](#manual-checks-the-tests-dont-cover). |
| Minecraft | 3D preview models: player (classic and slim), cape and creeper, plus a cube for blocks. No other mobs, no poses. | Other mobs can be added in `packages/mc/src/models.ts`. |
| GIF | Transparency is on or off per pixel (pixels under 50% opacity become transparent), and at most 256 colours per frame. | GIF limitation. Use Aseprite or a PNG spritesheet for soft edges. |
| Aseprite | Tilemap layers are skipped. Groups are flattened into their layers. Indexed files are saved back as RGBA. | |
| Reference images | Kept on the device only, not synced. | By design, to keep uploads small. |
| Thumbnails | A drawing created by importing or from a template has a thumbnail on the server only after someone opens it. | The local thumbnail is made right away. |
| Browsers | Only Chromium has been tested automatically. Saving to a chosen file and folder works only in Chromium browsers. | Others download the file. |
| Build | The main JavaScript bundle is about 600 KB, so Vite prints a size warning. | Harmless. Could be split by lazy-loading the admin page and dialogs. |

### Fixed bugs worth remembering

These broke once and could break again in the same way.

- **New drawing dialog froze the page.** A zustand selector returned a new array on every call
  (`useLibrary((s) => s.drawings.filter(...))`), which React 19 treats as a changing value and re-renders
  forever. Select the stored array and filter it in `useMemo`.
- **Frame duration saved twice.** The input saved on Enter and again on the blur that followed, making
  two undo steps. Enter now only blurs the input.
- **Shortcuts stopped working after ticking a checkbox.** The shortcut handler ignored every focused
  `<input>`. It now ignores only text fields.
- **Building a pack right after editing a path used the old path.** The pack dialog read settings from
  the store, which updates after an async save. The dialog now keeps its own copy.
- **The Docker build broke when a workspace package was added.** The Dockerfile copies each package's
  `package.json` by name. Add new packages there, in both `COPY` sections.
- **The smoke test failed on a short pepper.** The server needs at least 32 characters. Use
  `openssl rand -base64 48`.

### Reporting a bug

Open an issue with:

- what you did, what you expected, and what happened;
- the browser and device, and whether you were signed in or a guest, online or offline;
- the drawing as a `.pxp` file (File → Download .pxp) if it is about a drawing;
- for server problems: the server log around that time (`docker compose logs --since 30m pixel-painter`),
  without passwords or invite codes.

When fixing it, add a test that fails without the fix, in `packages/*/test`, `apps/server/test` or
`e2e/`. If the bug could come back in the same way, add it to [Fixed bugs worth remembering](#fixed-bugs-worth-remembering).
