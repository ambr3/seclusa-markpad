/* Tests for MarkPad's pure logic. No dependencies: run with `node --test test/*.test.mjs`. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { deflateRawSync, deflateSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const jsDir = join(here, "..", "static", "js");
const DocText = createRequire(import.meta.url)(join(here, "..", "doc-text.js"));

function load(file, extra = {}) {
  const source = readFileSync(join(jsDir, file), "utf8");
  const win = { ...extra };
  const mod = { exports: {} };
  new Function("window", "module", "exports", source)(win, mod, mod.exports);
  return mod.exports && Object.keys(mod.exports).length ? mod.exports : win;
}

const Tighten = load("tighten.js");
const Highlight = load("highlight.js");

/* ------------------------------------------------------------------ tighten */

test("tighten cleans filler, bullets and whitespace", () => {
  const raw = "  Basically,   the   app   should   feel   calm.\n\n- Actually, keep everything on this device\n- keep everything on this device\n";
  const r = Tighten.tighten(raw);
  assert.equal(r.mode, "tighten");
  assert.match(r.output, /^- The app should feel calm\./m);
  assert.match(r.output, /^- Keep everything on this device$/m);
  assert.equal((r.output.match(/Keep everything on this device/g) || []).length, 1);
  assert.ok(r.stats.savedChars > 0);
  assert.ok(r.stats.savedTokens >= 0);
});

test("outline produces headings and compact bullets", () => {
  const raw = "App idea\n\nBasically I think we should build a local editor. Actually it needs Markdown export and syntax colours. Also maybe add a way to shorten notes for AI.\n\nTodo: fix the save state.";
  const r = Tighten.outline(raw);
  assert.equal(r.mode, "outline");
  assert.match(r.output, /^## App idea/m);
  assert.match(r.output, /^## /m);
  assert.match(r.output, /^- /m);
  assert.ok(!/\bbasically\b/i.test(r.output));
  assert.ok(r.stats.outputChars < r.stats.inputChars);
});

test("empty input stays empty and does not divide by zero", () => {
  for (const fn of [Tighten.tighten, Tighten.outline]) {
    const r = fn("");
    assert.equal(r.output, "");
    assert.equal(r.stats.savedPercent, 0);
    assert.equal(r.stats.inputTokens, 0);
  }
});

test("token estimate is a deterministic local heuristic", () => {
  assert.equal(Tighten.tokenEstimate(""), 0);
  assert.equal(Tighten.tokenEstimate("abcd"), 1);
  assert.equal(Tighten.tokenEstimate("a".repeat(40)), 10);
});

test("fenced code is preserved through tightening", () => {
  const raw = "Idea\n\n```js\nconst x = 1;\n```";
  const r = Tighten.tighten(raw);
  assert.match(r.output, /```js\nconst x = 1;\n```/);
});

test("tighten and outline split ordinary comma rambles into bullets", () => {
  const raw = "look very profesional (ignore my theme template), use correct colred text for coding, big feature converting rambling ideas to md so ai can read it better and using less tokens where i start to write to much";
  const t = Tighten.tighten(raw);
  const o = Tighten.outline(raw);
  assert.ok(t.output.split("\n").length >= 4, "tighten should break up the ramble");
  assert.ok(o.output.split("\n").length > t.output.split("\n").length, "outline should split further");
  assert.ok(!/\bvery\b/i.test(o.output));
});

test("outline saves tokens on filler-heavy rambling notes", () => {
  const raw = "Basically I think I want to make an app that lets me write rough ideas and then turn them into clean markdown so that AI can read it better and use fewer tokens when I start to write too much. Actually it should be very local and private, and maybe also really easy to use.";
  const o = Tighten.outline(raw);
  assert.ok(o.stats.savedPercent >= 10, "outline should save at least 10% of estimated tokens");
  assert.ok(!/\b(basically|actually|really|very)\b/i.test(o.output));
});

test("CSS hides elements with the hidden class", () => {
  const css = readFileSync(join(here, "..", "static", "css", "app.css"), "utf8");
  assert.match(css, /\.hidden\s*\{\s*display:\s*none\s*!important/);
});

test("NUL placeholders in user text cannot forge internal tokens", () => {
  const raw = "Idea\u0000F0\u0000\n\n```js\nconst x = 1;\n```\n\u0000C0\u0000";
  const out = Tighten.tighten(raw).output;
  assert.ok(!out.includes("\u0000"));
  assert.ok(!out.includes("undefined"));
});

/* ---------------------------------------------------------------- highlight */

test("syntax colouring escapes HTML and tags tokens", () => {
  const out = Highlight.code('const x = "<script>"; // note', "javascript");
  assert.ok(!out.includes("<script>"));
  assert.ok(out.includes("&lt;script&gt;"));
  assert.match(out, /class="t-keyword">const</);
  assert.match(out, /class="t-string">/);
  assert.match(out, /class="t-comment">/);
});

test("all built-in languages resolve and colour safely", () => {
  for (const lang of Highlight.langs) {
    const out = Highlight.code('<b>"x" # comment 123</b>', lang);
    assert.ok(!out.includes("<b>"));
    assert.ok(out.length > 0);
  }
  assert.equal(Highlight.code("plain <text>", "plain"), "plain &lt;text&gt;");
});

test("NUL bytes are stripped from highlighted and previewed text", () => {
  assert.ok(!Highlight.code("a\u0000b", "javascript").includes("\u0000"));
  assert.ok(!Highlight.renderMarkdown("# a\u0000b").includes("\u0000"));
});

test("markdown preview does not double-escape display URLs", () => {
  const out = Highlight.renderMarkdown("[docs](https://example.com/?a=1&b=2)");
  assert.match(out, /https:\/\/example\.com\/\?a=1&amp;b=2/);
  assert.ok(!out.includes("&amp;amp;"));
  assert.ok(!out.includes("<a "));
});

test("saved percent reflects token savings, not character savings", () => {
  const r = Tighten.tighten("Basically, basically, basically, we should build a local editor.");
  assert.equal(r.stats.savedPercent, Math.round((r.stats.savedTokens / r.stats.inputTokens) * 100));
});

test("markdown preview escapes raw HTML and never emits clickable links", () => {
  const out = Highlight.renderMarkdown("# Title\n\nhello **world** <img src=x onerror=alert(1)>\n\n[click](javascript:alert(1))\n\n- item\n\n```js\nconst a = 1;\n```");
  assert.ok(!out.includes("<img"));
  assert.ok(!out.includes("<a "));
  assert.match(out, /<h2>Title<\/h2>/);
  assert.match(out, /<strong>world<\/strong>/);
  assert.match(out, /\(link removed\)/);
  assert.match(out, /<li>item<\/li>/);
  assert.match(out, /class="t-keyword">const/);
});

/* -------------------------------------------------------------------- store */

function memoryStorage(initial = {}) {
  return {
    _v: { ...initial },
    get length() { return Object.keys(this._v).length; },
    key(i) { return Object.keys(this._v)[i] ?? null; },
    getItem(k) { return k in this._v ? this._v[k] : null; },
    setItem(k, v) { this._v[k] = String(v); },
    removeItem(k) { delete this._v[k]; },
  };
}

function oneTab(text = "# Hi", key = "") {
  return { items: [{ id: "a", key, title: "Draft", text, mode: "markdown", language: "javascript" }], activeId: "a" };
}

test("store reads back what it wrote and clears only its own keys", () => {
  const storage = memoryStorage({ "somebody.elses.key": "keep me" });
  const { Store } = load("store.js", { localStorage: storage });
  Store.setTabs(oneTab());
  assert.equal(Store.getTabs().items[0].title, "Draft");
  assert.equal(Store.getTabs().items[0].text, "# Hi");
  assert.equal(Store.clearAll(), true);
  assert.equal(Store.getTabs().items[0].text, "");
  assert.equal(storage.getItem("somebody.elses.key"), "keep me");
});

test("corrupt stored data is preserved for recovery and cleared with the app", () => {
  const storage = memoryStorage({
    "markpad.tabs": "{bad json",
    "markpad.doc": JSON.stringify({ text: "old legacy text" }),
  });
  const { Store } = load("store.js", { localStorage: storage });
  assert.equal(Store.getTabs().items[0].text, "");
  assert.equal(Store.hasRecovery(), true);
  assert.equal(storage.getItem("markpad.recovery.tabs"), "{bad json");
  Store.setTabs(oneTab("new"));
  assert.equal(Store.getRecovery()[0].data, "{bad json");
  Store.clearAll();
  assert.equal(storage.getItem("markpad.recovery.tabs"), null);
});

test("setTabs reports failure when storage is blocked or full and keeps latest values", () => {
  const blocked = load("store.js", { localStorage: null });
  assert.equal(blocked.Store.setTabs(oneTab("B")), false);
  const storage = memoryStorage({ "markpad.tabs": JSON.stringify(oneTab("existing")) });
  storage.setItem = () => { throw new Error("QuotaExceededError"); };
  const { Store } = load("store.js", { localStorage: storage });
  assert.equal(Store.getTabs().items[0].text, "existing");
  assert.equal(Store.setTabs(oneTab("B")), false);
  assert.equal(Store.getTabs().items[0].text, "B");
  assert.equal(Store.clearAll(), true);
  assert.equal(storage.getItem("markpad.tabs"), null);
});

test("store preserves long paths, hidden panel, and reports failed clearing", () => {
  const storage = memoryStorage();
  const { Store } = load("store.js", { localStorage: storage });
  const key = "/" + "folder/".repeat(100) + "notes.md";
  Store.setTabs(oneTab("text", key));
  assert.equal(Store.getTabs().items[0].key, key);
  Store.setSettings({ pane: "none" });
  assert.equal(Store.getSettings().pane, "none");
  storage.removeItem = () => { throw new Error("blocked"); };
  assert.equal(Store.clearAll(), false);
});

test("settings clamp NaN and Infinity font sizes", () => {
  for (const bad of [NaN, Infinity, "abc"]) {
    const storage = {
      _v: { "markpad.settings": JSON.stringify({ fontSize: String(bad) }) },
      getItem(k) { return k in this._v ? this._v[k] : null; },
      setItem(k, v) { this._v[k] = String(v); },
      removeItem(k) { delete this._v[k]; },
    };
    const { Store } = load("store.js", { localStorage: storage });
    assert.equal(Store.getSettings().fontSize, 14);
  }
});

test("AppImage-only build has no PWA service worker, manifest or offline shell", () => {
  const root = join(here, "..");
  for (const file of ["sw.js", "manifest.json", "offline.html", "static/icons"]) {
    assert.throws(() => readFileSync(join(root, file)), /ENOENT/);
  }
  const html = readFileSync(join(root, "index.html"), "utf8");
  const appJs = readFileSync(join(jsDir, "app.js"), "utf8");
  assert.doesNotMatch(html, /manifest\.json|apple-touch-icon|serviceWorker|worker-src/);
  assert.doesNotMatch(appJs, /serviceWorker|sw\.js/);
});

test("About dialog carries GPL-3.0-only, full license text and the two allowed links", () => {
  const root = join(here, "..");
  const html = readFileSync(join(root, "index.html"), "utf8");
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const licenseJs = readFileSync(join(jsDir, "license.js"), "utf8");
  const main = readFileSync(join(root, "main.js"), "utf8");
  assert.equal(pkg.name, "seclusa-markpad");
  assert.equal(pkg.productName, "Seclusa MarkPad");
  assert.match(html, /<title>Seclusa MarkPad<\/title>/);
  assert.match(html, /static\/logo\.svg/);
  assert.match(html, /id="aboutBackdrop"/);
  assert.match(html, /What you can open/);
  for (const ext of [".docx", ".odt", ".rtf", ".doc", ".pdf", ".md", ".txt", ".json", ".csv"]) {
    assert.ok(html.includes("<code>" + ext + "</code>"), "About should list " + ext);
  }
  assert.match(html, /no\s+extension at all/);
  assert.match(main, /menuCommand\("About Seclusa MarkPad", "about"\)/);
  assert.match(html, /GPL-3\.0-only/);
  assert.match(html, /href="https:\/\/github\.com\/ambr3"[^>]*rel="noopener noreferrer"/);
  assert.match(html, /href="https:\/\/ambr3\.github\.io\/site\/"[^>]*rel="noopener noreferrer"/);
  assert.match(licenseJs, /GNU GENERAL PUBLIC LICENSE/);
  assert.match(main, /EXTERNAL_LINKS = \["https:\/\/github\.com\/ambr3", "https:\/\/ambr3\.github\.io\/site\/"\]/);
  assert.match(main, /assets", "seclusa-markpad\.png/);
});

test("store keeps multiple open files and restores the active one", () => {
  const storage = {
    _v: {},
    getItem(k) { return k in this._v ? this._v[k] : null; },
    setItem(k, v) { this._v[k] = String(v); },
    removeItem(k) { delete this._v[k]; },
  };
  const { Store } = load("store.js", { localStorage: storage });
  const tabs = {
    items: [
      { id: "a", key: "/docs/a.md", title: "a", text: "# A", mode: "markdown", language: "javascript" },
      { id: "b", key: "/docs/b.txt", title: "b", text: "plain", mode: "plain", language: "javascript" },
    ],
    activeId: "b",
  };
  assert.equal(Store.setTabs(tabs), true);
  const back = Store.getTabs();
  assert.equal(back.items.length, 2);
  assert.equal(back.activeId, "b");
  assert.equal(back.items[0].text, "# A");
  assert.equal(back.items[1].mode, "plain");
  Store.clearAll();
  assert.equal(Store.getTabs().items.length, 1);
  assert.equal(Store.getTabs().items[0].text, "");
});

test("existing single-document storage migrates into the open files list", () => {
  const storage = {
    _v: { "markpad.doc": JSON.stringify({ title: "Old", text: "# Legacy", mode: "markdown", language: "javascript" }) },
    getItem(k) { return k in this._v ? this._v[k] : null; },
    setItem(k, v) { this._v[k] = String(v); },
    removeItem(k) { delete this._v[k]; },
  };
  const { Store } = load("store.js", { localStorage: storage });
  const tabs = Store.getTabs();
  assert.equal(tabs.items.length, 1);
  assert.equal(tabs.items[0].title, "Old");
  assert.equal(tabs.items[0].text, "# Legacy");
});

/* ---------------------------------------------------------------- file opens */

test("desktop shell accepts file paths from the file manager and single-instance relaunch", () => {
  const main = readFileSync(join(here, "..", "main.js"), "utf8");
  assert.match(main, /name: path\.basename\(arg\), path: arg/);
  assert.match(main, /app\.on\("second-instance"/);
  assert.match(main, /openFromArgv\(process\.argv\)/);
  assert.match(main, /did-finish-load/);
  const appStub = {
    setName() {}, requestSingleInstanceLock: () => true, quit() {}, on() {},
    whenReady: () => new Promise(() => {}), getAppPath: () => "/app",
  };
  const electron = {
    app: appStub,
    BrowserWindow: function () {},
    Menu: { setApplicationMenu() {}, buildFromTemplate: () => ({}) },
    session: {
      defaultSession: {
        setSpellCheckerEnabled() {}, setPermissionRequestHandler() {},
        setPermissionCheckHandler() {}, webRequest: { onBeforeRequest() {} },
      },
    },
  };
  const proc = { argv: ["/app/markpad", join(here, "..", "main.js")], execPath: "/app/markpad" };
  const nodeRequire = createRequire(import.meta.url);
  const localRequire = (name) => name === "electron" ? electron
    : name.startsWith("./") ? nodeRequire(join(here, "..", name)) : nodeRequire(name);
  const { fileFromArgv } = new Function("require", "process", main + "\nreturn { fileFromArgv };")(
    localRequire, proc
  );
  const opened = fileFromArgv(["/app/markpad", "--flag", join(here, "..", "README.md"), "--"]);
  assert.equal(opened.name, "README.md");
  assert.match(opened.text, /Seclusa MarkPad<\/h1>/);
  const uri = "file://" + encodeURI(join(here, "..", "README.md"));
  const fromUri = fileFromArgv(["/app/markpad", uri]);
  assert.equal(fromUri.name, "README.md");
  assert.match(fromUri.text, /Seclusa MarkPad<\/h1>/);
  const spacedUri = "file://" + encodeURI(join(here, "..", "README.md")).replace(/ /g, "%20");
  assert.equal(fileFromArgv(["/app/markpad", spacedUri]).name, "README.md");
  const fs = nodeRequire("node:fs");
  const workerModule = { exports: {} };
  const fakeFs = {
    ...fs,
    openSync: () => 42,
    fstatSync: () => ({ isFile: () => true, size: 2000001 }),
    closeSync() {},
  };
  vm.runInNewContext(readFileSync(join(here, "..", "extract-worker.js"), "utf8"), {
    module: workerModule, Buffer, TextDecoder,
    require: (name) => name === "node:fs" ? fakeFs
      : name.startsWith("./") ? nodeRequire(join(here, "..", name)) : nodeRequire(name),
  });
  assert.equal(workerModule.exports.loadFile("/docs/large.txt").error, "That file is too large (2 MB text limit).");
  assert.equal(fileFromArgv(["/app/markpad", join(here, "..", "missing.md")]).error, "Could not read that file.");
  const fallback = fileFromArgv([
    "/app/markpad", join(here, "..", "missing.md"), uri
  ]);
  assert.equal(fallback.name, "README.md");
  assert.match(fallback.text, /Seclusa MarkPad<\/h1>/);
});

test("AppImage desktop entry declares file types and passes file arguments", () => {
  const packager = join(here, "..", "..", "..", "tools", "electron-appimage", "make_appimage.sh");
  if (existsSync(packager)) {
    const script = readFileSync(packager, "utf8");
    const marker = "<<'PY'\n";
    const start = script.lastIndexOf('python3 - "$APPDIR/${SLUG}.desktop"');
    assert.ok(start >= 0);
    const bodyStart = script.indexOf(marker, start) + marker.length;
    const body = script.slice(bodyStart, script.indexOf("\nPY\n", bodyStart));
    const pkg = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8"));
    const capture = "import sys, contextlib\n" +
      "def capture_open(*args, **kwargs):\n" +
      "    return contextlib.nullcontext(sys.stdout)\n";
    const output = execFileSync("python3", ["-c", capture + body.replace("with open(", "with capture_open("), "stdout", pkg.productName, pkg.description, pkg.name, pkg.mimeType], { encoding: "utf8" });
    assert.match(output, /^Exec=AppRun %F$/m);
    assert.ok(output.includes("MimeType=" + pkg.mimeType));
    assert.match(script, /MIMETYPE="\$\{MIMETYPE-/);
    assert.match(script, /pkg\.get\("mimeType"\)/);
  }
  const appJs = readFileSync(join(jsDir, "app.js"), "utf8");
  assert.match(appJs, /window\.MarkPadOpenFile = function/);
  assert.match(appJs, /CODE_EXTS/);
  // Editor text is transparent; the highlight layer is what actually displays
  // it, so any programmatic load must repaint via render().
  assert.match(appJs, /function applySettingsUI\(\)[\s\S]*?\n    render\(\);\n  \}/);
});

test("main process and renderer enforce the same text size limit", () => {
  const main = readFileSync(join(here, "..", "main.js"), "utf8");
  const appJs = readFileSync(join(jsDir, "app.js"), "utf8");
  const mainLimit = Number(main.match(/MAX_OPEN_BYTES = (\d+)/)[1]);
  const rendererLimit = Number(appJs.match(/MAX_IMPORT_CHARS = (\d+)/)[1]);
  assert.equal(mainLimit, rendererLimit);
  assert.equal(DocText.MAX_TEXT_CHARS, mainLimit);
  assert.match(appJs, /if \(file\.size > \(ext === "json" \? MAX_PROJECT_BYTES : MAX_IMPORT_CHARS\)\)/);
});

test("a renderer failure while opening a file shows an error instead of failing silently", async () => {
  const main = readFileSync(join(here, "..", "main.js"), "utf8");
  let ready;
  const scripts = [];
  const fakeWin = {
    isDestroyed: () => false,
    show() {}, focus() {},
    on() {},
    loadFile: () => Promise.resolve(),
    webContents: {
      once() {}, on() {},
      executeJavaScript(code) {
        scripts.push(code);
        return Promise.reject(new Error("renderer error"));
      },
    },
  };
  const electron = {
    app: {
      setName() {}, requestSingleInstanceLock: () => true, quit() {}, on() {},
      whenReady: () => new Promise((resolve) => { ready = resolve; }),
      getAppPath: () => "/app",
    },
    BrowserWindow: function () { return fakeWin; },
    Menu: { setApplicationMenu() {}, buildFromTemplate: () => ({}) },
    session: {
      defaultSession: {
        setSpellCheckerEnabled() {}, setPermissionRequestHandler() {},
        setPermissionCheckHandler() {}, webRequest: { onBeforeRequest() {} },
      },
    },
  };
  const proc = { argv: ["/app/markpad"], execPath: "/app/markpad" };
  const nodeRequire = createRequire(import.meta.url);
  const localRequire = (name) => name === "electron" ? electron
    : name.startsWith("./") ? nodeRequire(join(here, "..", name)) : nodeRequire(name);
  const { openFromArgv } = new Function("require", "process", "__dirname", main + "\nreturn { openFromArgv };")(
    localRequire,
    proc,
    join(here, "..")
  );
  ready();
  await new Promise((resolve) => setImmediate(resolve));
  openFromArgv(["/app/markpad", join(here, "..", "README.md")]);
  for (let i = 0; i < 100 && !scripts.some((code) => code.includes("Could not open that file.")); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(scripts.some((code) => code.includes("Could not open that file.")));
});

test("left drawer lists open files and closes them only on explicit ×", () => {
  const root = join(here, "..");
  const html = readFileSync(join(root, "index.html"), "utf8");
  const appJs = readFileSync(join(jsDir, "app.js"), "utf8");
  const css = readFileSync(join(root, "static", "css", "app.css"), "utf8");
  assert.match(html, /id="btnFiles"/);
  assert.match(html, /id="fileDrawer"/);
  assert.match(html, /id="fileDrawerBackdrop"/);
  assert.match(html, /id="fileList"/);
  assert.match(html, /id="fileCount"/);
  assert.match(css, /\.file-drawer\s*\{[^}]*left:\s*0/);
  assert.match(appJs, /function renderFileList\(\)/);
  assert.match(appJs, /function switchDoc\(id\)/);
  assert.match(appJs, /function closeDoc\(id\)/);
  assert.match(appJs, /openDocs\.splice\(index, 1\)/);
  assert.match(appJs, /data-close-id/);
  assert.match(appJs, /Store\.setTabs\(\{ items: openDocs, activeId: activeId \}\)/);
});

test("status bar shows the opened file type and native menu replaces toolbar clutter", () => {
  const root = join(here, "..");
  const html = readFileSync(join(root, "index.html"), "utf8");
  const appJs = readFileSync(join(jsDir, "app.js"), "utf8");
  const css = readFileSync(join(root, "static", "css", "app.css"), "utf8");
  const main = readFileSync(join(root, "main.js"), "utf8");

  assert.match(html, /id="fileTypeBadge" class="file-type"/);
  assert.match(css, /\.file-type\s*\{/);
  assert.match(css, /\.file-type\.extracted\s*\{/);
  assert.match(appJs, /function fileTypeInfo\(filename\)/);
  assert.match(appJs, /function fileTypeFromKey\(key\)/);
  assert.match(appJs, /function applyFileTypeUI\(\)/);
  assert.match(appJs, /badge\.textContent = label/);
  assert.match(appJs, /fileTypeFromKey\(item\.key\)\.label/);
  assert.match(appJs, /EXTRACTED_TYPES/);

  // Toolbar/menu clutter moved into Electron's native File / Edit / View / Help menu.
  for (const dead of ["btnMore", "moreMenu", "btnOpen", "btnSave", "btnCopy", "btnWrap", "btnTheme"]) {
    assert.ok(!html.includes('id="' + dead + '"'), "stale toolbar control " + dead);
    assert.ok(!appJs.includes('$("' + dead + '")') && !appJs.includes('getElementById("' + dead + '")'),
      "stale handler for " + dead);
  }
  for (const label of ["File", "Edit", "View", "Help"]) {
    assert.ok(main.includes('label: "' + label + '"'), "missing menu " + label);
  }
  for (const command of ["new", "open", "save", "copy", "export", "clear", "about", "wrap", "theme"]) {
    assert.match(main, new RegExp('menuCommand\\([^\\n]*"' + command + '"'));
    assert.match(appJs, new RegExp('case "' + command + '":'));
  }
  assert.match(main, /function runRendererCommand\(command\)/);
  assert.match(main, /window\.MarkPadCommand/);
  assert.match(appJs, /window\.MarkPadCommand = function \(command\)/);
  assert.doesNotMatch(main, /ipcMain|ipcRenderer|preload\s*:/);
});

test("native menu clicks dispatch the matching renderer command", () => {
  const main = readFileSync(join(here, "..", "main.js"), "utf8");
  let template = null;
  const scripts = [];
  const fakeWin = {
    isDestroyed: () => false,
    webContents: {
      executeJavaScript(code, userGesture) {
        scripts.push({ code, userGesture });
        return Promise.resolve(true);
      },
    },
  };
  const electron = {
    app: {
      setName() {}, requestSingleInstanceLock: () => true, quit() {}, on() {},
      whenReady: () => new Promise(() => {}), getAppPath: () => "/app",
    },
    BrowserWindow: function () { return fakeWin; },
    Menu: { setApplicationMenu() {}, buildFromTemplate(t) { template = t; return {}; } },
    session: {
      defaultSession: {
        setSpellCheckerEnabled() {}, setPermissionRequestHandler() {},
        setPermissionCheckHandler() {}, webRequest: { onBeforeRequest() {} },
      },
    },
  };
  const proc = { argv: ["/app/markpad"], execPath: "/app/markpad" };
  const nodeRequire = createRequire(import.meta.url);
  const localRequire = (name) => name === "electron" ? electron
    : name.startsWith("./") ? nodeRequire(join(here, "..", name)) : nodeRequire(name);
  const { buildMenu, setWindow } = new Function("require", "process", "__dirname",
    main + "\nreturn { buildMenu, setWindow: function (w) { mainWindow = w; } };"
  )(localRequire, proc, join(here, ".."));
  setWindow(fakeWin);
  buildMenu();
  const items = new Map();
  for (const menu of template) {
    for (const item of menu.submenu) items.set(menu.label + ":" + item.label, item);
  }
  assert.equal(items.get("File:Save a copy").accelerator, "CmdOrCtrl+S");
  assert.equal(items.get("File:Open file…").accelerator, "CmdOrCtrl+O");
  items.get("File:Open file…").click();
  items.get("File:Save a copy").click();
  items.get("File:Copy document").click();
  items.get("Help:About Seclusa MarkPad").click();
  items.get("View:Toggle word wrap").click();
  for (const command of ["open", "save", "copy", "about", "wrap"]) {
    assert.ok(scripts.some((s) => s.code.includes('window.MarkPadCommand("' + command + '")')),
      "menu should dispatch " + command);
  }
  // Native menu clicks must grant browser-side user activation so the renderer's
  // <input type=file>.click() and navigator.clipboard.writeText() work.
  assert.equal(scripts.length, 5);
  assert.ok(scripts.every((s) => s.userGesture === true), "menu commands must pass userGesture=true");
});

/* ------------------------------------------------------- document extraction */

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zipFixture(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, "utf8");
    const data = deflateRawSync(content);
    const crc = crc32(Buffer.from(content, "utf8"));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

function pdfFixture(objects) {
  let out = "%PDF-1.4\n";
  const offsets = [];
  for (const [num, body] of objects) {
    offsets.push([num, out.length]);
    out += num + " 0 obj\n" + body + "\nendobj\n";
  }
  const xref = out.length;
  out += "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n";
  for (const [, off] of offsets) out += String(off).padStart(10, "0") + " 00000 n \n";
  out += "trailer\n<< /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n";
  return Buffer.from(out, "latin1");
}

function docFixture() {
  // Minimal OLE2/CFB v3 with WordDocument + 1Table in the mini-stream.
  const word = Buffer.alloc(0x300);
  word.writeUInt16LE(0x0200, 0x0a); // fWhichTblStm -> 1Table
  "Hello".split("").forEach((ch, i) => word.writeUInt16LE(ch.charCodeAt(0), 0x200 + i * 2));
  const plc = Buffer.alloc(16);
  plc.writeUInt32LE(0, 0);
  plc.writeUInt32LE(5, 4);
  plc.writeUInt32LE(0x200, 8 + 2); // PCD.fc -> UTF-16LE at 0x200
  const clx = Buffer.alloc(5 + plc.length);
  clx[0] = 0x02;
  clx.writeUInt32LE(plc.length, 1);
  plc.copy(clx, 5);
  word.writeUInt32LE(0, 0x1a2); // fcClx
  word.writeUInt32LE(clx.length, 0x1a6); // lcbClx
  const table = Buffer.from(clx);

  const mini = Buffer.concat([word, table]);
  const miniCount = Math.ceil(mini.length / 64);
  const paddedMini = Buffer.alloc(miniCount * 64);
  mini.copy(paddedMini);

  const dir = Buffer.alloc(512);
  function dirEntry(off, name, type, start, size) {
    const encoded = Buffer.from(name + "\0", "utf16le");
    encoded.copy(dir, off);
    dir.writeUInt16LE(encoded.length, off + 64);
    dir[off + 66] = type;
    dir.writeUInt32LE(start, off + 116);
    dir.writeUInt32LE(size, off + 120);
  }
  dirEntry(0, "Root Entry", 5, 3, paddedMini.length);
  dirEntry(128, "WordDocument", 2, 0, word.length);
  dirEntry(256, "1Table", 2, Math.ceil(word.length / 64), table.length);

  const fat = Buffer.alloc(512);
  fat.writeUInt32LE(0xfffffffd, 0); // FAT sector
  fat.writeUInt32LE(0xfffffffe, 4 * 1); // directory
  fat.writeUInt32LE(0xfffffffe, 4 * 2); // mini FAT
  fat.writeUInt32LE(4, 4 * 3); // mini stream continues in sector 4
  fat.writeUInt32LE(0xfffffffe, 4 * 4);
  const miniFat = Buffer.alloc(512);
  for (let i = 0; i < miniCount; i++) miniFat.writeUInt32LE(i === miniCount - 1 ? 0xfffffffe : i + 1, i * 4);

  const header = Buffer.alloc(512);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0);
  header.writeUInt16LE(9, 0x1e);
  header.writeUInt16LE(6, 0x20);
  header.writeUInt32LE(1, 0x2c);
  header.writeUInt32LE(1, 0x30);
  header.writeUInt32LE(4096, 0x38);
  header.writeUInt32LE(2, 0x3c);
  header.writeUInt32LE(1, 0x40);
  header.writeUInt32LE(0xfffffffe, 0x44);
  header.writeUInt32LE(0, 0x4c);
  return Buffer.concat([header, fat, dir, miniFat, paddedMini, Buffer.alloc(512)]);
}

test("plain text of any extension or no extension opens, while binary is rejected", () => {
  assert.equal(DocText.extractDocumentText(Buffer.from("Hello\r\nworld\n"), "notes.TXT").text, "Hello\nworld\n");
  assert.equal(DocText.extractDocumentText(Buffer.from("README body"), "README").text, "README body");
  assert.equal(DocText.extractDocumentText(Buffer.from("a,b\n1,2"), "data.csv").text, "a,b\n1,2");
  assert.equal(DocText.extractDocumentText(Buffer.from("clean text\0more text"), "note.txt").text, "clean textmore text");
  assert.throws(() => DocText.extractDocumentText(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]), "pic.png"), /not a text document/);
});

test("docx and odt text is extracted from ZIP packages", () => {
  const docx = zipFixture({
    "word/document.xml": '<w:document><w:body><w:p><w:t>First &amp;</w:t><w:tab/><w:t>line</w:t></w:p><w:p><w:t>Second</w:t></w:p></w:body></w:document>'
  });
  assert.equal(DocText.extractDocumentText(docx, "report.docx").text, "First &\tline\nSecond");
  const odt = zipFixture({
    "content.xml": '<office:text><text:h>Title</text:h><text:p>One<text:s text:c="2"/>two<text:line-break/>three</text:p></office:text>'
  });
  assert.equal(DocText.extractDocumentText(odt, "notes.odt").text, "Title\nOne  two\nthree");
});

test("rtf text is extracted without control words or ignored destinations", () => {
  const rtf = Buffer.from("{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}\\f0 Hello\\par Tab\\tab \\'e9 \\u233? done}", "latin1");
  assert.equal(DocText.extractDocumentText(rtf, "letter.rtf").text, "Hello\nTab\té é done");
});

test("legacy .doc text is extracted from the OLE2 piece table", () => {
  assert.equal(DocText.extractDocumentText(docFixture(), "old.doc").text, "Hello");
});

test("pdf text is extracted from compressed content streams and ToUnicode maps", () => {
  const content = "BT /F1 12 Tf (Hello PDF) Tj ET";
  const stream = deflateSync(content);
  const pdf = pdfFixture([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>"],
    [4, "<< /Length " + stream.length + " /Filter /FlateDecode >>\nstream\n" + stream.toString("latin1") + "\nendstream"]
  ]);
  assert.equal(DocText.extractDocumentText(pdf, "sample.pdf").text, "Hello PDF");

  const cmap = deflateSync("1 beginbfchar\n<0001> <0048>\n<0002> <0069>\nendbfchar");
  const mapped = deflateSync("BT <00010002> Tj ET");
  const mappedPdf = pdfFixture([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, "<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>"],
    [4, "<< /Length " + mapped.length + " /Filter /FlateDecode >>\nstream\n" + mapped.toString("latin1") + "\nendstream"],
    [5, "<< /ToUnicode 6 0 R >>"],
    [6, "<< /Length " + cmap.length + " /Filter /FlateDecode >>\nstream\n" + cmap.toString("latin1") + "\nendstream"]
  ]);
  assert.equal(DocText.extractDocumentText(mappedPdf, "mapped.pdf").text, "Hi");
});

test("desktop shell passes any readable text document to the renderer", () => {
  const main = readFileSync(join(here, "..", "main.js"), "utf8");
  const appStub = {
    setName() {}, requestSingleInstanceLock: () => true, quit() {}, on() {},
    whenReady: () => new Promise(() => {}), getAppPath: () => "/app",
  };
  const electron = {
    app: appStub,
    BrowserWindow: function () {},
    Menu: { setApplicationMenu() {}, buildFromTemplate: () => ({}) },
    session: {
      defaultSession: {
        setSpellCheckerEnabled() {}, setPermissionRequestHandler() {},
        setPermissionCheckHandler() {}, webRequest: { onBeforeRequest() {} },
      },
    },
  };
  const proc = { argv: ["/app/markpad"], execPath: "/app/markpad" };
  const nodeRequire = createRequire(import.meta.url);
  const localRequire = (name) => name === "electron" ? electron
    : name.startsWith("./") ? nodeRequire(join(here, "..", name)) : nodeRequire(name);
  const { fileFromArgv } = new Function("require", "process", main + "\nreturn { fileFromArgv };")(
    localRequire, proc
  );
  const noExt = join(here, "..", "LICENSE");
  assert.equal(fileFromArgv(["/app/markpad", noExt]).name, "LICENSE");
  assert.match(fileFromArgv(["/app/markpad", noExt]).text, /GNU GENERAL PUBLIC LICENSE/);
  const uri = "file://" + encodeURI(join(here, "..", "README.md"));
  assert.equal(fileFromArgv(["/app/markpad", uri]).name, "README.md");
  const png = join(here, "..", "assets", "seclusa-markpad.png");
  assert.equal(fileFromArgv(["/app/markpad", png]).error, "That file is not a text document.");
  assert.equal(fileFromArgv(["/app/markpad", join(here, "..", "missing.txt")]).error, "Could not read that file.");
});

test("MarkPad project MIME list covers plain text and document formats", () => {
  const pkg = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8"));
  for (const type of [
    "text/plain", "text/markdown", "text/csv", "application/json",
    "application/rtf", "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.oasis.opendocument.text", "application/pdf"
  ]) {
    assert.ok(pkg.mimeType.split(";").includes(type), "missing MIME " + type);
  }
  const html = readFileSync(join(here, "..", "index.html"), "utf8");
  assert.match(html, /<input type="file" id="fileInput" hidden>/);
});

test("Office documents keep literal text and omit deleted content and field codes", () => {
  const docx = zipFixture({
    "word/document.xml": '<w:document><w:p><w:t>&lt;div&gt; &amp;lt; kept</w:t>' +
      '<w:del><w:r><w:delText>deleted</w:delText></w:r></w:del>' +
      '<w:r><w:instrText>HYPERLINK secret</w:instrText></w:r></w:p></w:document>',
    "word/media/unused.bin": "unused"
  });
  assert.equal(DocText.extractDocumentText(docx, "report.docx").text, "<div> &lt; kept");
  assert.deepEqual([...DocText.readZipEntries(docx).keys()], ["word/document.xml"]);
  const central = docx.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  docx.writeUInt32LE((docx.readUInt32LE(central + 16) ^ 1) >>> 0, central + 16);
  assert.throws(() => DocText.extractDocumentText(docx, "report.docx"), /damaged ZIP entry/);
});

test("RTF handles Unicode fallbacks, skipped groups and table rows", () => {
  const rtf = String.raw`{\rtf1\ansi{\*\unknown hidden\} still hidden}A\uc2\u233?? B\trowd One\cell Two\cell\row Three\cell Four\cell\row}`;
  const text = DocText.extractDocumentText(Buffer.from(rtf, "latin1"), "letter.rtf").text;
  assert.match(text, /^Aé B/);
  assert.doesNotMatch(text, /hidden/);
  assert.match(text, /One\tTwo\nThree\tFour/);
});

test("PDF follows page order and keeps separate font maps", () => {
  const stream = (body) => "<< /Length " + Buffer.byteLength(body, "latin1") + " >>\nstream\n" + body + "\nendstream";
  const pdf = pdfFixture([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [2, "<< /Type /Pages /Kids [4 0 R 3 0 R] /Count 2 >>"],
    [3, "<< /Type /Page /Parent 2 0 R /Contents 5 0 R /Resources << /Font << /F1 7 0 R >> >> >>"],
    [4, "<< /Type /Page /Parent 2 0 R /Contents 6 0 R /Resources << /Font << /F1 7 0 R /F2 9 0 R >> >> >>"],
    [5, stream("BT /F1 12 Tf <41> Tj ET")],
    [6, stream("BT /F1 12 Tf <41> Tj /F2 12 Tf <41> Tj ET")],
    [7, "<< /ToUnicode 8 0 R >>"],
    [8, stream("1 begincodespacerange\n<00> <ff>\nendcodespacerange\n1 beginbfchar\n<41> <0058>\nendbfchar")],
    [9, "<< /ToUnicode 10 0 R >>"],
    [10, stream("1 begincodespacerange\n<00> <ff>\nendcodespacerange\n1 beginbfchar\n<41> <0059>\nendbfchar")]
  ]);
  assert.equal(DocText.extractDocumentText(pdf, "pages.pdf").text.replace(/\s+/g, " "), "XY X");
});

test("conversion preserves meaningful words, symbols, headings and inline code", () => {
  const text = "## Existing heading\n\nMore than ten people came.\n\n- Use C++\n- Use C#\n- Keep `a  b   c` as written";
  const result = Tighten.tighten(text);
  assert.match(result.output, /^## Existing heading$/m);
  assert.match(result.output, /More than ten people came/i);
  assert.match(result.output, /C\+\+/);
  assert.match(result.output, /C#/);
  assert.ok(result.output.includes("`a  b   c`"));
  assert.equal(Tighten.charCount("  abc  "), 7);
});

test("Markdown keeps numbered list starts and underscores inside words", () => {
  const html = Highlight.renderMarkdown("3. snake_case_name\n4. _emphasis_");
  assert.match(html, /<ol start="3">/);
  assert.match(html, /snake_case_name/);
  assert.match(html, /<em>emphasis<\/em>/);
  assert.equal(Highlight.code("# First\n# Second", "markdown").split("\n")[1].replace("Second", "First"),
    Highlight.code("# First\n# Second", "markdown").split("\n")[0]);
});

test("second launch opens several relative files and literal file URI characters", async () => {
  const main = readFileSync(join(here, "..", "main.js"), "utf8");
  const handlers = {};
  let ready;
  const scripts = [];
  const win = {
    isDestroyed: () => false, isMinimized: () => false, show() {}, focus() {}, on() {},
    loadFile: () => Promise.resolve(),
    webContents: {
      once() {}, on() {},
      executeJavaScript(code) { scripts.push(code); return Promise.resolve(true); }
    }
  };
  const electron = {
    app: {
      setName() {}, requestSingleInstanceLock: () => true, quit() {},
      on(name, fn) { handlers[name] = fn; },
      whenReady: () => new Promise((resolve) => { ready = resolve; }),
      getAppPath: () => "/app"
    },
    BrowserWindow: function () { return win; },
    Menu: { setApplicationMenu() {}, buildFromTemplate: () => ({}) },
    session: {
      defaultSession: {
        setSpellCheckerEnabled() {}, setPermissionRequestHandler() {},
        setPermissionCheckHandler() {}, webRequest: { onBeforeRequest() {} }
      }
    }
  };
  const nodeRequire = createRequire(import.meta.url);
  const localRequire = (name) => name === "electron" ? electron
    : name.startsWith("./") ? nodeRequire(join(here, "..", name)) : nodeRequire(name);
  const api = new Function("require", "process", "__dirname", main + "\nreturn { pathFromArg };")(
    localRequire, { argv: ["/app/markpad"], execPath: "/app/markpad" }, join(here, "..")
  );
  assert.equal(api.pathFromArg("file:///docs/a#b?c.md"), "/docs/a#b?c.md");
  ready();
  await new Promise((resolve) => setImmediate(resolve));
  handlers["second-instance"]({}, ["/app/markpad", "README.md", "package.json"], join(here, ".."));
  for (let i = 0; i < 150 && scripts.filter((s) => s.includes("window.MarkPadOpenFile({")).length < 2; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const opened = scripts.filter((s) => s.includes("window.MarkPadOpenFile({"));
  assert.equal(opened.length, 2);
  assert.ok(opened[0].includes(JSON.stringify(join(here, "..", "README.md"))));
  assert.ok(opened[1].includes(JSON.stringify(join(here, "..", "package.json"))));
});

test("bundled Electron version is recorded for builds and security alerts", () => {
  const root = join(here, "..");
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  const electron = pkg.devDependencies.electron;
  assert.match(electron, /^\d+\.\d+\.\d+$/);
  assert.match(pkg.electronLinuxSha256, /^[0-9a-f]{64}$/);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  assert.equal(lock.packages[""].devDependencies.electron, electron);
  assert.equal(lock.packages["node_modules/electron"].version, electron);
  assert.ok(readFileSync(join(root, "README.md"), "utf8").includes(`bundles Electron ${electron}`));
});
