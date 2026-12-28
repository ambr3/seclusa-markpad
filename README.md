# Seclusa MarkPad

A private, offline editor for text, code and Markdown on Linux (64-bit).

## Get started

1. Download the AppImage from [Releases](https://github.com/ambr3/seclusa-markpad/releases).
2. Right-click the file, open **Properties**, and allow it to run as a program.
3. Double-click it to start MarkPad.

To open Word documents, RTF files or PDFs, right-click the document and choose
**Open With → Seclusa MarkPad**. You may need to add MarkPad to your desktop
with an AppImage manager first. These documents open as plain text, without
their original formatting or images.

## Features

- **Markup, Code and Plain modes** — write Markdown with a live preview, edit code with syntax colours, or use a plain text editor.
- **Ideas → MD** — turn rough notes into shorter Markdown. **Tighten** cleans up your writing, and **Outline** makes headings and bullet points.
- **Autosave** — keeps up to 50 open documents on your device. Use **Save a copy** or **Export project** to keep a separate file.

| Shortcut | Action |
|---|---|
| Ctrl+N | New document |
| Ctrl+O | Open a text file |
| Ctrl+S | Save a copy |
| Ctrl+K | Ideas → MD |

## Privacy

MarkPad has no accounts, ads or tracking. Your documents stay on your device,
and the app works without internet access. The two links in **About** open in
your browser only when you click them.

MarkPad's own code uses no npm packages. The AppImage includes
[Electron](https://www.electronjs.org/), which runs the app as a desktop window.

## Build and test

From the MarkPad folder, run the tests with Node.js:

```sh
node --test test/*.test.mjs
```

The downloadable AppImage is built with the developer's local packaging script,
which bundles Electron 45.8.2. Ready-to-use downloads are on the
[Releases](https://github.com/ambr3/seclusa-markpad/releases) page.

## Licence

[GPL-3.0-only](LICENSE). Copyright (C) 2026 ambr3.
