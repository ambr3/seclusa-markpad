"use strict";

/*
 * Seclusa MarkPad — Electron desktop shell (AppImage only).
 *
 * Loads the local static page. No Node in the renderer, no preload bridge, no
 * IPC, and all network requests are cancelled before they leave the process.
 * The renderer's own CSP enforces connect-src 'none' too. Two allow-listed
 * About links open in the system browser on an explicit click.
 */

const { app, BrowserWindow, Menu, session, shell, dialog } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { fileURLToPath } = require("node:url");
const { Worker } = require("node:worker_threads");
const { loadFile } = require("./extract-worker");

app.setName("Seclusa MarkPad");

if (app.commandLine && typeof app.commandLine.appendSwitch === "function") {
  for (const name of [
    "disable-background-networking",
    "disable-component-update",
    "disable-default-apps",
    "disable-sync",
    "disable-domain-reliability",
    "disable-breakpad",
    "disable-spell-checking",
    "dns-prefetch-disable",
    "no-pings",
  ]) {
    app.commandLine.appendSwitch(name);
  }
  app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND");
  app.commandLine.appendSwitch("proxy-server", "http://127.0.0.1:9");
  app.commandLine.appendSwitch("proxy-bypass-list", "<-loopback>");
  app.commandLine.appendSwitch("disable-features", "Spellcheck,NetworkPrediction,PreconnectToSearch");
  app.commandLine.appendSwitch("force-webrtc-ip-handling-policy", "disable_non_proxied_udp");
  app.commandLine.appendSwitch("webrtc-ip-handling-policy", "disable_non_proxied_udp");
}

const EXTERNAL_LINKS = ["https://github.com/ambr3", "https://ambr3.github.io/site/"];

function openAllowedExternal(url) {
  if (typeof url !== "string") return false;
  const allowed = EXTERNAL_LINKS.some((link) => {
    const base = link.replace(/\/$/, "");
    return url === base || url === base + "/";
  });
  if (!allowed) return false;
  const failed = () => showRendererError("Could not open that link in your browser.");
  try {
    Promise.resolve(shell.openExternal(url)).catch(failed);
  } catch (err) {
    failed();
  }
  return true;
}

// Must match MAX_IMPORT_CHARS in static/js/app.js and MAX_TEXT_CHARS in
// doc-text.js so a file accepted here is never rejected by the renderer.
const MAX_OPEN_BYTES = 2000000;
const EXTRACT_TIMEOUT_MS = 15000;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

let mainWindow = null;
let desktopReady = false;
const openQueue = [];
let delivering = false;
let retryDelivery = false;

function currentDirectory() {
  return typeof process.cwd === "function" ? process.cwd() : ".";
}

function resolvePath(arg, cwd) {
  if (path.isAbsolute(arg)) return path.resolve(arg);
  const base = typeof cwd === "string" && cwd ? cwd : currentDirectory();
  return path.resolve(base, arg);
}

function pathFromArg(raw, cwd) {
  if (!/^file:\/\//i.test(raw)) return raw;
  if (/[?#]/.test(raw)) {
    try {
      return fileURLToPath(raw.replace(/[?#]/g, (c) => encodeURIComponent(c)));
    } catch (err) {
      return null;
    }
  }
  try {
    return fileURLToPath(raw);
  } catch (err) {
    return null;
  }
}

function isDevelopmentApp(arg, cwd) {
  const resolved = resolvePath(arg, cwd);
  const appPath = resolvePath(app.getAppPath(), cwd);
  if (resolved === appPath) return true;
  if (resolved === path.join(appPath, "main.js") || resolved === path.join(appPath, "package.json")) return true;
  try {
    return fs.realpathSync(resolved) === fs.realpathSync(appPath);
  } catch (err) {
    return false;
  }
}

function* argumentsToOpen(argv, cwd, launched) {
  let endOfOptions = false;
  let firstPositional = true;
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (typeof raw !== "string" || !raw) continue;
    // AppImage relaunches can use a different mount path for the same launcher.
    if (i === 0 && launched) continue;
    if (!endOfOptions && raw === "--") {
      endOfOptions = true;
      continue;
    }
    if (!endOfOptions && raw.startsWith("-")) continue;
    const arg = pathFromArg(raw, cwd);
    if (!arg) {
      yield { error: "Could not read that file." };
      continue;
    }
    if (!endOfOptions) {
      if (arg === process.execPath || arg === app.getAppPath()) continue;
      const resolved = resolvePath(arg, cwd);
      if (resolved === process.execPath) continue;
      if (firstPositional && i > 0) {
        firstPositional = false;
        if (isDevelopmentApp(arg, cwd)) continue;
      }
      firstPositional = false;
    }
    yield { arg: arg };
  }
}

function payloadFor(arg, result) {
  if (!result || result.error) return result;
  return { name: path.basename(arg), path: arg, text: result.text };
}

function fileFromArgv(argv) {
  let firstError = null;
  for (const entry of argumentsToOpen(argv || [], undefined, false)) {
    const result = entry.error ? entry : payloadFor(entry.arg, loadFile(entry.arg));
    if (!result) continue;
    if (!result.error) return result;
    if (!firstError) firstError = result;
  }
  return firstError;
}

function loadFileAsync(arg) {
  return new Promise((resolve) => {
    let worker = null;
    let timer = null;
    let settled = false;
    function finish(result) {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (worker) {
        try {
          Promise.resolve(worker.terminate()).catch(() => {});
        } catch (err) {
        }
      }
      resolve(result);
    }
    try {
      worker = new Worker(path.join(__dirname, "extract-worker.js"), {
        workerData: { markpadFile: arg },
        resourceLimits: { maxOldGenerationSizeMb: 512 },
      });
      timer = setTimeout(() => finish({ error: "That file took too long to open." }), EXTRACT_TIMEOUT_MS);
      worker.once("message", (result) => finish(result));
      worker.once("error", () => finish({ error: "Could not read that file." }));
      worker.once("exit", () => finish({ error: "Could not read that file." }));
    } catch (err) {
      finish({ error: "Could not read that file." });
    }
  });
}

function showNativeError(message) {
  try {
    if (dialog && typeof dialog.showErrorBox === "function") {
      dialog.showErrorBox("Seclusa MarkPad", message);
    }
  } catch (err) {
  }
}

function showRendererError(message) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    showNativeError(message);
    return;
  }
  try {
    Promise.resolve(mainWindow.webContents.executeJavaScript(
      "(function(){var msg=" + JSON.stringify(message) +
        ";if(window.MarkPadToast){window.MarkPadToast(msg);return true;}" +
        "var t=document.getElementById('toast');if(t){t.textContent=msg;t.hidden=false;return true;}return false;})()"
    )).then((shown) => {
      if (shown === false) showNativeError(message);
    }).catch(() => showNativeError(message));
  } catch (err) {
    showNativeError(message);
  }
}

async function deliverPending() {
  if (delivering || !openQueue.length || !mainWindow || mainWindow.isDestroyed()) return;
  delivering = true;
  retryDelivery = false;
  try {
    while (openQueue.length && mainWindow && !mainWindow.isDestroyed()) {
      const entry = openQueue[0];
      if (!entry.payload) {
        const result = await loadFileAsync(entry.arg);
        if (!result) {
          openQueue.shift();
          continue;
        }
        entry.payload = payloadFor(entry.arg, result);
      }
      const win = mainWindow;
      if (!win || win.isDestroyed()) break;
      const payload = entry.payload;
      let result;
      try {
        win.show();
        win.focus();
        result = await win.webContents.executeJavaScript(
          "(function(){return typeof window.MarkPadOpenFile === 'function' " +
            "? window.MarkPadOpenFile(" + JSON.stringify(payload) + ") : 'not-ready';})()"
        );
      } catch (err) {
        openQueue.shift();
        showRendererError(payload.error || "Could not open that file.");
        continue;
      }
      if (result === "not-ready") {
        if (retryDelivery) {
          retryDelivery = false;
          continue;
        }
        break;
      }
      openQueue.shift();
    }
  } catch (err) {
    if (openQueue.length) openQueue.shift();
    showRendererError("Could not open that file.");
    retryDelivery = true;
  } finally {
    delivering = false;
    if (retryDelivery) {
      retryDelivery = false;
      if (openQueue.length && mainWindow && !mainWindow.isDestroyed()) {
        Promise.resolve().then(deliverPending);
      }
    }
  }
}

function openFromArgv(argv, workingDirectory) {
  for (const entry of argumentsToOpen(argv || [], workingDirectory, true)) {
    if (entry.error) openQueue.push({ payload: entry });
    else openQueue.push({ arg: resolvePath(entry.arg, workingDirectory) });
  }
  deliverPending();
}

function configureSession(ses) {
  ses.setSpellCheckerEnabled(false);
  if (typeof ses.setSpellCheckerLanguages === "function") {
    try {
      ses.setSpellCheckerLanguages([]);
    } catch (err) {
      showNativeError("Could not fully disable spell checking.");
    }
  }
  if (typeof ses.setSpellCheckerDictionaryDownloadURL === "function") {
    ses.setSpellCheckerDictionaryDownloadURL("file:///dev/null/");
  }
  ses.setPermissionRequestHandler((_contents, _permission, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.webRequest.onBeforeRequest((details, callback) => {
    const url = typeof details.url === "string" ? details.url : "";
    const allowed = /^file:\/\/\//i.test(url) || /^blob:/i.test(url) ||
      /^data:/i.test(url) || url === "about:blank";
    callback({ cancel: !allowed });
  });
}

function configureContents(contents) {
  if (typeof contents.setWebRTCIPHandlingPolicy === "function") {
    contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  }
}

function buildWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 480,
    backgroundColor: "#0f1117",
    icon: path.join(__dirname, "assets", "seclusa-markpad.png"),
    title: "Seclusa MarkPad",
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      navigateOnDragDrop: false,
      devTools: false,
    },
  });

  const win = mainWindow;
  configureContents(win.webContents);
  win.once("ready-to-show", () => {
    if (!win.isDestroyed()) win.show();
  });
  win.webContents.on("did-finish-load", () => {
    if (delivering) retryDelivery = true;
    else deliverPending();
  });
  const loadFailed = () => {
    showNativeError("Could not load Seclusa MarkPad.");
    app.quit();
  };
  try {
    Promise.resolve(win.loadFile(path.join(__dirname, "index.html"))).catch(loadFailed);
  } catch (err) {
    loadFailed();
  }
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });
}

// The native menu calls a fixed renderer command dispatcher. No preload bridge
// and no IPC channels are added: this uses the same one-way executeJavaScript
// path as file delivery, with a command name from the menu template only.
function runRendererCommand(command) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  // Menu clicks are explicit user actions: userGesture=true grants browser-side
  // activation so renderer APIs like <input type=file>.click() and
  // navigator.clipboard.writeText() work from the native menu.
  const failed = () => showRendererError("Could not run that menu command.");
  try {
    Promise.resolve(mainWindow.webContents.executeJavaScript(
      "(function(){return typeof window.MarkPadCommand === 'function' " +
        "? window.MarkPadCommand(" + JSON.stringify(command) + ") : 'not-ready';})()",
      true
    )).then((result) => {
      if (result === "not-ready") failed();
    }).catch(failed);
  } catch (err) {
    failed();
  }
}

function menuCommand(label, command, accelerator) {
  var item = { label: label, click: function () { runRendererCommand(command); } };
  if (accelerator) item.accelerator = accelerator;
  return item;
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: "File",
      submenu: [
        menuCommand("New document", "new", "CmdOrCtrl+N"),
        menuCommand("Open file…", "open", "CmdOrCtrl+O"),
        menuCommand("Save a copy", "save", "CmdOrCtrl+S"),
        menuCommand("Copy document", "copy", "CmdOrCtrl+Shift+C"),
        menuCommand("Export project (.json)", "export"),
        { type: "separator" },
        menuCommand("Clear all local data", "clear"),
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        menuCommand("Markup mode", "mode-markdown"),
        menuCommand("Code mode", "mode-code"),
        menuCommand("Plain mode", "mode-plain"),
        { type: "separator" },
        menuCommand("Toggle side panel", "panel"),
        menuCommand("Ideas → MD", "ideas", "CmdOrCtrl+K"),
        menuCommand("Toggle word wrap", "wrap"),
        menuCommand("Toggle light/dark theme", "theme"),
        { type: "separator" },
        { role: "reload" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Help",
      submenu: [
        menuCommand("About Seclusa MarkPad", "about"),
      ],
    },
  ]));
}

app.on("web-contents-created", (_event, contents) => {
  configureContents(contents);
  contents.setWindowOpenHandler(({ url }) => {
    openAllowedExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event) => {
    event.preventDefault();
    openAllowedExternal(event.url);
  });
  contents.on("will-redirect", (event) => event.preventDefault());
});

const configuredSessions = new WeakSet();

function lockDownSession(ses) {
  if (configuredSessions.has(ses)) return;
  configureSession(ses);
  configuredSessions.add(ses);
}

app.on("session-created", (ses) => {
  try {
    lockDownSession(ses);
  } catch (err) {
    showNativeError("Could not apply Seclusa MarkPad privacy settings.");
    app.quit();
  }
});

app.whenReady().then(() => {
  if (!gotLock) return;

  // No window in this app ever needs the network, so nothing is allowed out.
  lockDownSession(session.defaultSession);

  try {
    buildMenu();
  } catch (err) {
    showNativeError("Could not create the application menu.");
  }
  openFromArgv(process.argv);
  buildWindow();
  desktopReady = true;

  app.on("activate", () => {
    try {
      if (BrowserWindow.getAllWindows().length === 0) buildWindow();
    } catch (err) {
      showNativeError("Could not open the Seclusa MarkPad window.");
    }
  });
}).catch(() => {
  showNativeError("Could not start Seclusa MarkPad.");
  app.quit();
});

app.on("second-instance", (_event, argv, workingDirectory) => {
  try {
    if (desktopReady && (!mainWindow || mainWindow.isDestroyed())) buildWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
    }
    openFromArgv(argv, workingDirectory);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
  } catch (err) {
    showRendererError("Could not open that file.");
  }
});

app.on("window-all-closed", () => app.quit());
