# Seclusa MarkPad

A private, offline **text, code and Markdown** desktop app (Linux AppImage) with
a clean dark professional editor and a local **Ideas → MD** converter that turns
rough writing into compact Markdown for an AI to read with fewer tokens.

No accounts, no analytics, no third-party scripts, no remote fonts, no network
calls (`connect-src 'none'` in the page CSP, plus all HTTP/WS requests cancelled
in the desktop shell). Everything stays on this device.

## What it does

- **Three editor modes**
  - **Markup** — Markdown editing with live sanitised preview, headings, lists,
    quotes and fenced code blocks with syntax colouring.
  - **Code** — syntax colouring for JavaScript, HTML, CSS, JSON, Python, Bash
    and Markdown, with a language picker and Tab-to-indent.
  - **Plain** — plain text with no formatting.
- **Ideas → MD (the big feature)** — two local, undoable conversion modes:
  - **Tighten** — removes filler and duplicate lines, tidies spacing and punctuation,
    and formats rough notes into headings/bullets while keeping your voice.
  - **Outline** — more aggressive: pulls out compact headings and short bullet
    points, splitting long rambling sentences into separate points.
  - Shows **before/after token estimates**, characters saved and percentage saved,
    plus preview, Apply to editor, Copy `.md` and Download `.md`.
  - Deterministic local rules only — no cloud AI, no network. Token counts are
    estimates (≈4 characters per token), not exact model tokenisation.
- **Files** — **Files** button on the left opens a slide-out list of every file
  you have opened; click a row to switch to it, click `×` to close it. Files
  stay open until you close them (up to 50), and the open list is saved locally.
  Closing a non-empty document asks for confirmation and does not delete the
  original file. Reopening a file with different content keeps your existing
  edits and offers to open a separate copy. Autosaves locally and opens any
  plain-text document (any extension, including no extension). Use the file
  manager's **Open With** to extract text from `.docx`, `.odt`, `.rtf`, `.doc`
  and `.pdf` files. The
  status bar shows the opened **file type badge** (e.g. `MD`, `TXT`, `JSON`,
  `DOCX`, `PDF`, highlighted when text was extracted from a document).
- **Native menu bar** — File (New, Open, Save a copy, Copy, Export project,
  Clear local data, Quit), Edit (standard Undo/Redo/Cut/Copy/Paste/Select All),
  View (editor modes, side panel, Ideas → MD, word wrap, light/dark theme, zoom,
  full screen) and Help (About). Toolbar controls stay minimal; shortcuts
  `Ctrl/Cmd+N` new, `Ctrl/Cmd+O` open, `Ctrl/Cmd+S` save a copy,
  `Ctrl/Cmd+K` Ideas → MD, `Ctrl/Cmd+Shift+C` copy.
- **Editor comfort** — line numbers, word/char/line/~token status bar, font size.
- **About** — lists the file types you can open, GPL-3.0-only notice with the
  full license text bundled locally, plus links to
  [github.com/ambr3](https://github.com/ambr3) and
  [ambr3.github.io/site/](https://ambr3.github.io/site/) (open in your browser
  only when you click them).

## Build / run the AppImage

This is an **AppImage-only** desktop app; there is no PWA, service worker or web
manifest. The shared local toolchain packages this folder into a Linux x64
AppImage with no npm and no `node_modules`:

```sh
cd /home/ambr3/ambr3-dev
tools/electron-appimage/make_appimage.sh "apps/MarkPad"
```

Result: `apps/MarkPad/dist/Seclusa-MarkPad-0.1.1-x86_64.AppImage`.
Run it with:

```sh
./dist/Seclusa-MarkPad-0.1.1-x86_64.AppImage
```

The desktop shell (`main.js`) loads the local `index.html` with `sandbox: true`,
no Node integration, no preload bridge and no IPC; all network requests are
cancelled. Its working data is the renderer's `localStorage`.

### Opening files from the file manager

Pass a file path (or `file://` URI) to open it directly:

```sh
./dist/Seclusa-MarkPad-0.1.1-x86_64.AppImage notes.md
```

Double-clicking a document in your file manager uses the AppImage's desktop
entry (`Exec=AppRun %F`), which declares plain-text, Markdown, code, JSON, CSV,
RTF, `.doc`, `.docx`, `.odt` and PDF MIME types. Office and PDF files are read
locally in a background worker and opened as editable plain text — formatting,
images and scanned (image-only) PDFs are not preserved. A second launch while
Seclusa MarkPad is already running sends the selected files to the open window.

If you previously registered an older AppImage as the default for `.md`/`.txt`,
re-integrate the new AppImage (or re-select Seclusa MarkPad in "Open With") so
the desktop launcher picks up the updated entry.

## Layout

```
index.html                  desktop shell renderer, CSP, About dialog
main.js                     Electron desktop shell
extract-worker.js           background file reading and text extraction
doc-text.js                 local plain-text + Office/PDF text extraction
package.json                desktop app metadata (including MIME associations)
assets/seclusa-markpad.png  AppImage icon
static/logo.svg             header and About logo
static/css/app.css          dark/light pro editor UI + syntax token palette
static/js/theme-boot.js     pre-paint theme
static/js/store.js          local storage with blocked-storage fallback
static/js/tighten.js        local idea -> Markdown converter + stats
static/js/highlight.js      syntax colouring + safe Markdown preview
static/js/license.js        bundled GPL-3.0-only text for About
static/js/app.js            UI wiring
tools/make_icons.py         regenerates assets/seclusa-markpad.png (needs Pillow)
test/logic.test.mjs         node --test tests for the pure logic
LICENSE                     GNU GPL v3 only, Copyright (C) 2026 ambr3
```

## Security and privacy

- `connect-src 'none'` in the CSP; no third-party code, fonts or CDNs.
- Document extraction uses only Node built-ins in the main process, with size
  caps on input files and decompressed streams, and a 15-second timeout.
  No external tools or services.
- All user text is escaped before being rendered; generated HTML uses only
  allow-listed tags. Preview links are display-only text (never clickable), so
  no referrer or visit leaks out.
- The Electron shell cancels all HTTP/WS requests; the only outbound URLs are
  the two About links (`https://github.com/ambr3` and
  `https://ambr3.github.io/site/`), allow-listed in `main.js` and opened in the
  system browser only on an explicit click.
- Spell checking and dictionary downloads are disabled.
- Clearing local data removes only this app's keys.
- If saved data cannot be read, MarkPad keeps a recovery copy and offers to
  download it.

## Tests

```sh
node --test test/*.test.mjs
```

## Licence

GPL-3.0-only (see `LICENSE`). Copyright (C) 2026 ambr3.
