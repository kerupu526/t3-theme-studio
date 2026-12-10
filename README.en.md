# T3 Theme Studio

[한국어](README.md) · **English**

A Figma-style desktop app for T3 Code themes. Every edit shows up in the T3 Code app right away.
It also has a built-in code editor (Monaco, the editor inside VS Code), so code edits go live too.

> From 0.8.0 on, only the desktop app ships. The VS Code extension (`.vsix`) ended at 0.7.1; its features (code editing, completion, diagnostics) moved into the app's **Code** tab.

## How it works

```
my-theme.t3theme.css  (+ assets/)  ──on every edit──▶  ~/.t3/userdata/themes/my-theme.json
   GUI designer / code editor         assets inlined as data: URIs   (T3 Code watches this folder → the app repaints)
```

- The `.t3theme.css` file is the single source of truth. The designer and the Code tab edit the same file. Edits from another editor or an AI assistant show up in the app right away.
- **Asset auto-conversion**: put images or fonts in `assets/` next to the theme file and reference them with `url("./assets/file")`. When the theme is applied they're inlined as `data:` URIs. Only assets you actually use are inlined.
- Run **Apply to T3 Code** once and that theme becomes the current one. After that, edits apply live.

## Designer (GUI)

Opening a theme in the app opens the designer. The layout follows Figma.

| Area | What it does |
| --- | --- |
| Center canvas | The real T3 Code screen (see [Preview](#preview)) on an infinite canvas you can zoom and pan. Hover shows a blue outline; click selects (corner handles, size badge). Drop an image onto an element and it becomes that element's background. |
| Bottom toolbar | Move (V) and Hand (H) tools, dark/light preview, zoom menu |
| Left: Layers | The stable T3 selectors as a grouped tree. A purple dot means the element has styles; dimmed entries aren't in the preview but still apply in the real app. |
| Left: Assets | Add images and fonts. CSS budget bar (assets, styles, remaining), per-asset inlined size list, and the theme background image (up to 16 MB). |
| Right: Design | With nothing selected: **base colors**, **presets**, theme name, id, base mode, the **chat background** (solid, gradient, or image), and a short how-to. With an element selected: layer (opacity, corner radius, hide), size and padding, fill, border, text, effects (shadow, background blur), related color roles, and other CSS properties. |
| Right: Color roles | Search and edit the 61 color roles for the mode you're previewing |
| Top bar | Undo/redo, sync status, **Code** (show or hide the Code tab), **Apply to T3 Code** (green while T3 Code is using this theme) |
| Bottom drawer | **Code** (the whole file), hand-written CSS (`@keyframes`, `@media`, complex selectors…), the generated CSS, and Problems. Drag its top edge to resize; double-click it to reset. |

### Code tab
The drawer's **Code** tab edits the whole `.t3theme.css` file in Monaco, the editor inside VS Code. It loads the first time you open it, so the canvas stays fast.
- Edits are saved and applied to T3 Code 0.2 s after you stop typing; Ctrl+S saves at once.
- Designer edits and undo show up in the code right away, and the other way round.
- Errors and warnings are underlined. **코드에서 보기** (show in code) in the Problems list jumps there.
- Completion: the 61 color roles with their defaults inside a color block (`.t3-colors-dark { }`), the app's CSS variables after `var(`, and T3's stable selectors and color blocks outside rules.
- Hovering a color role or app variable shows what it is and its defaults.

### Quick start
1. With nothing selected, the right panel shows **Base colors** (background, accent, text) and **Presets** (T3 default, Dracula, Nord, Tokyo Night, Catppuccin, Gruvbox, One Dark, Rosé Pine, and more). Change those three colors or click a preset, and the other color roles (sidebar, cards, borders, bubbles…) follow. Roles you edited by hand in the Color roles tab stay as they are.
2. Click anything on the canvas to style it. The path above the selection shows its parents; click one, double-click the canvas, or press **Shift+Enter** to select one level up.
3. If T3 Code is using a different theme, a banner says so, with a button to apply this one. Once it's applied, the top-bar button turns green (**live**) and every edit shows up in the app right away.

### Preview
The canvas renders T3 Code's own markup with T3 Code's own stylesheet, applied the same way the app applies a theme (`data-theme-id` on `<html>`, colors as `--app-theme-*` variables, your CSS on top).
- The stylesheet and its fonts are read from your installed T3 Code (`resources/server.asar`) and cached in `%LOCALAPPDATA%\t3-theme-studio\t3-css`. Nothing from T3 Code's CSS ships with this app, and the cache refreshes when T3 Code updates. Set `T3_THEME_STUDIO_SERVER_ASAR` to point at a non-standard install.
- The markup (`media/t3-preview.json`) is a snapshot of a real T3 Code thread with sample text only, taken from a throwaway instance. Rebuild it from a capture with `node tools/build-preview.js`, which strips the machine name, remote images, and editable fields. T3 Code is MIT-licensed, (c) T3 Tools
- Clicking text inside a user message selects the bubble. Note that the real app styles user text with `.chat-markdown` too, so a `.chat-markdown` rule affects both sides.
- Without T3 Code installed, the canvas falls back to the built-in mock screen.
- Not in the snapshot (dimmed in Layers): thread details card, terminal drawer, switch, select, popover, menu, tooltip.

### Fills and gradients
Click a fill row to open its popover, with **Solid**, **Gradient**, and **Image** tabs.
- Gradient: pick linear or radial and set the angle. Click the bar to add a color stop. Drag stops or move them with the arrow keys; Delete removes one.
- Image: pick an asset image or the theme background image, then choose size (cover, contain, tile, original) and position.

### Adjusting numbers
Drag the icon or letter (W, H, X, Y…) on the left of any number field left or right to change the value. Hold Shift for 10× steps or Alt for 0.1× steps. The ↑/↓ keys inside the field work too. This covers opacity, size, radius, padding, angle, shadow, gradient stop position, and every other number.

### Canvas controls
| Action | How |
| --- | --- |
| Zoom | Ctrl+wheel (around the cursor), `+` / `-` |
| Pan | Wheel (vertical), Shift+wheel (horizontal), Space+drag, middle-button drag, Hand tool (H) |
| Zoom to fit | Shift+1 |
| Zoom to selection | Shift+2 |
| 100% | Shift+0 |
| Select the parent element | Shift+Enter, or double-click |
| Deselect, close popover | Esc |
| Undo / redo | Ctrl+Z / Ctrl+Shift+Z |

Everything also works from the keyboard: arrow keys move through, expand, and collapse the layer tree, and switch tabs and toggles.

File structure: header (`@id`, `@name`, `@appearance`) → color blocks → `@designer-start … @designer-end` (managed by the GUI) → hand-written CSS (preserved exactly as written).

## Usage

### Running the app
```
npm install          # once: Tauri CLI and Monaco (a Rust toolchain is needed too)
npm run app -- my-theme.t3theme.css      # desktop app (dev build)
npm run studio                           # server only, opens your default browser
```
Since 1.0.0 the app runs on Tauri (Rust + WebView2) instead of Electron; the installer went from ~120 MB to a few MB. It opens as a **desktop app** with its own window and taskbar icon; an installed app also takes `--browser`.

Requirements: Windows 10/11 with the Microsoft Edge WebView2 runtime (built into Windows 11 and current Windows 10; the installer fetches it when missing).

The app starts on a **home screen** (a small file manager), and every theme you open gets its own **tab** in the title bar, like Figma.
- **Recent files**: themes you opened in the app, newest first.
- **My themes folder**: `.t3theme.css` files in your work folder (`~/T3Themes` by default). New themes are saved here, along with an AI-assistant guide (`T3-THEME-GUIDE.md`) the first time.
- **T3 Code themes**: what T3 Code has installed. Click one to edit it. If no edit file exists yet, one is made in your work folder from the installed JSON.
- Cards show a small preview drawn from the theme's own colors. Switch to list view with the buttons beside the search box. Right-click a card (or use its ⋯ button) to open, duplicate, apply, show in folder, move to the trash, or remove it from recents.
- The bottom of the sidebar shows which theme T3 Code is using right now.
- Open tabs are restored the next time you start the app.

| Shortcut | Action |
|---|---|
| Ctrl+N / Ctrl+T | New theme (name, dark/light, starting preset) |
| Ctrl+O | Open a file |
| Ctrl+W | Close the current tab (pending edits are saved first) |
| Ctrl+Tab / Ctrl+Shift+Tab, Ctrl+PageDown / PageUp | Next / previous tab |
| Ctrl+1 … Ctrl+8 | Go to a tab (1 is Home); Ctrl+9 goes to the last tab |
| Ctrl+F | Search on the home screen |

Opening a second copy of the app (or dragging a file onto the exe) opens the file as a new tab in the window that is already running.

The designer server runs inside the app and listens on 127.0.0.1 only, behind a random token. Edits to the same file from another editor sync both ways.
Options: `--themes-dir DIR`, `--work-dir DIR` (where new themes go; default `~/T3Themes`), `--state-file PATH` (recent-files list), `--port N`, `--cli PATH` (path to the t3 CLI), `--browser` (default browser instead of the app), `--no-open` (server only; prints the URL).
The window has no system title bar: the tab strip is the title bar, with minimize/maximize/close at the top right. Drag an empty part of the strip to move the window (double-click maximizes). On Windows 11, hovering the maximize button shows snap layouts.
In the app, Ctrl+Shift+I opens DevTools and Ctrl+R reloads.

#### Windows app (exe)
```
npm run dist
```
Builds into `dist/` (needs a Rust toolchain):
- `T3-Theme-Studio-<version>-portable.exe`: a single standalone exe (Monaco included).
- `T3-Theme-Studio-Setup-<version>.exe`: installs per user (no admin) with a Start menu shortcut. If 0.8 or older (Electron) is installed, it is removed first; the recent-files list stays, per-tab UI state (panel sizes etc.) resets once.
- `latest.json`: update info for a future in-app updater.

Neither needs Node or npm on the machine that runs it. You can drag a `.t3theme.css` file onto the exe, or pass it as an argument; the same options as above work. The exe isn't code-signed, so Windows SmartScreen may warn on first launch (More info → Run anyway). `npm run dist:dir` builds the exe without the installer.

Icon: `media/icon.svg` (and `icon-small.svg` for 32px and below) is the source. Rebuild the PNG/ICO with `npm run build:icons` (fetches Electron just for that); they are copied to `src-tauri/icons/` too.

## Rules enforced by the app
- `@id`: lowercase letters, digits, and hyphens only; built-in theme names aren't allowed.
- Color roles take literal colors only (`#hex`, `rgb()`, `oklch()`…).
- Blocked: `@import`, `image-set()`, `src()`, and external `url()` (use `assets/` instead).
- Total CSS (after asset inlining) is capped at 100,000 chars. A theme file is at most about 600 KB, and T3 Code loads at most 32 themes.
  → Use small SVG/WebP images and subset fonts with unused glyphs removed. Put large photos in the **theme background image** instead.
- The terminal text, file tree, and diff internals can't be changed with CSS; use color roles for those.

## Release
Releases live on GitHub Releases and on the home server. This PC only pushes a tag; GitHub Actions and the home server do the building and uploading.
```
npm run release
```
1. Runs the tests and pushes `main` and the `v<version>` tag.
2. GitHub Actions (`.github/workflows/release.yml`) tests and builds the installer and the portable exe on Windows and publishes the GitHub Release `v<version>`. The script follows the run until it finishes.
3. Every 5 minutes the home server checks for a new release and downloads the installer and `latest.json` (`tools/homesrv-pull.sh`, cron). The portable exe stays on GitHub only.
4. The home server keeps the newest 3 versions (the disk is small).

Bump `version` in `package.json` and `src-tauri/Cargo.toml` (same value) and commit first (Semantic Versioning). Options: `--no-test` (skip the local tests), `--no-watch` (don't wait for Actions). **Run workflow** in the Actions tab builds without publishing.

The files are served at **http://mirror.example:3300/** (Tailscale only) by a Caddy container: `~/t3-theme-studio/compose.yml` on the server (`docker compose up -d` in that folder). `latest.json` points at this server too. An in-app updater (Tauri updater) needs a signing key stored as an Actions secret.
