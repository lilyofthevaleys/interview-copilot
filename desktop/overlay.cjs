// Interview Copilot desktop overlay.
//
// A small, semi-transparent, always-on-top window that floats over every app
// (including full-screen video) and shows the same copilot panel as the web
// app: automatic answers from the live session plus a Claude chat box.
//
//   npm run overlay      (goes through desktop/launch.cjs)
//
// It starts listening to your Mac's audio by itself and answers the
// interviewer's questions automatically. It reuses a server that is already running, or starts one itself.
// This is an ordinary visible window: it does NOT hide from screen sharing.

const { app, BrowserWindow, globalShortcut, screen, Tray, Menu, nativeImage, shell, session, ipcMain } = require("electron");
const { spawn } = require("node:child_process");
const path = require("node:path");
const crypto = require("node:crypto");

const root = path.join(__dirname, "..");
try {
  process.loadEnvFile(path.join(root, ".env"));
} catch {}

const PORT = Number(process.env.PORT ?? 3737);
const BASE = `http://127.0.0.1:${PORT}`;
const IDLE_OPACITY = Math.min(1, Math.max(0.2, Number(process.env.OVERLAY_OPACITY ?? 0.6)));
const TOGGLE_KEY = process.env.OVERLAY_SHORTCUT || "CommandOrControl+Shift+Space";
const ASSIST_KEY = process.env.OVERLAY_ASSIST_SHORTCUT || "CommandOrControl+Shift+A";

// launch.cjs passes the Node binary that ran `npm`, because apps started through
// macOS LaunchServices get a minimal PATH without nvm's node.
const NODE_BINARY = (process.argv.find((a) => a.startsWith("--node-binary=")) || "").slice(14) || process.env.NODE_BINARY || "node";

let token = process.env.ACCESS_TOKEN || "";
let serverProc = null;
let win = null;
let tray = null;
let idleOpacity = IDLE_OPACITY;
let quitting = false;

async function serverUp() {
  try {
    const r = await fetch(`${BASE}/api/config`, { headers: { "x-access-token": token } });
    return r.status;
  } catch {
    return 0;
  }
}

/** Use the running server, or start one (with a token we know, if it is network-visible). */
async function ensureServer() {
  const status = await serverUp();
  if (status === 200) return;
  if (status === 401) throw new Error("A server is running with a random access token. Set ACCESS_TOKEN in .env, restart it, then start the overlay again.");
  if (!token && process.env.HOST && !["127.0.0.1", "localhost"].includes(process.env.HOST)) {
    token = crypto.randomBytes(12).toString("base64url");
  }
  serverProc = spawn(NODE_BINARY, [path.join(root, "server.js")], {
    cwd: root,
    env: { ...process.env, ACCESS_TOKEN: token },
    stdio: "inherit",
  });
  serverProc.on("error", (err) => console.error(`Couldn't start the server (${err.message}). Run \`npm start\` in another terminal first.`));
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if ((await serverUp()) === 200) return;
  }
  throw new Error("The server didn't start. Run `npm start` in another terminal and check its output.");
}

/**
 * The page asks for "display media" to listen to the call. Grant it straight
 * away with system audio (loopback): everything you hear, i.e. the other side of
 * the call. Your own microphone is not part of it. No share picker, no clicks.
 */
function grantSystemAudio() {
  // Audio only: no screen video, so macOS never asks for Screen Recording,
  // only for "System Audio Recording".
  // Chromium insists on a video source, so hand it the overlay's own page (which
  // needs no permission); the page drops that video track straight away.
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    if (!request.frame) return callback(null);
    callback({ video: request.frame, audio: "loopback" });
  });
}

function createWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const width = 400;
  const height = 560;
  win = new BrowserWindow({
    width,
    height,
    x: workArea.x + workArea.width - width - 16,
    y: workArea.y + 16,
    minWidth: 300,
    minHeight: 240,
    frame: false,
    resizable: true,
    skipTaskbar: true,
    fullscreenable: false,
    alwaysOnTop: true,
    backgroundColor: "#0f1115",
    title: "Interview Copilot",
    webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(__dirname, "preload.cjs") },
  });
  // Float above full-screen apps (e.g. full-screen YouTube) and follow you across Spaces.
  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setOpacity(idleOpacity);

  const q = new URLSearchParams({ view: "float", overlay: "1" });
  if (token) q.set("t", token);
  win.loadURL(`${BASE}/?${q}#live`);

  // Page errors and notes go to data/overlay.log, for troubleshooting.
  win.webContents.on("console-message", (e) => {
    if (e.level === "error" || e.level === "warning" || String(e.message).startsWith("[copilot]")) console.log(`page: ${e.message}`);
  });

  // Links in answers open in the normal browser, not inside the overlay.
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  // Solid while the mouse is over it or it has focus; see-through otherwise.
  const timer = setInterval(() => {
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    const p = screen.getCursorScreenPoint();
    const b = win.getBounds();
    const inside = p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height;
    const target = inside || win.isFocused() ? 1 : idleOpacity;
    if (Math.abs(win.getOpacity() - target) > 0.01) win.setOpacity(target);
  }, 120);
  // The × in the page (window.close) just hides the overlay, so it keeps listening.
  // Quit from the menu-bar icon.
  win.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
  });
  win.on("closed", () => {
    clearInterval(timer);
    win = null;
  });
}

function focusInput() {
  win?.webContents.executeJavaScript(`document.getElementById("askInput")?.focus()`).catch(() => {});
}

function showOverlay() {
  console.log("overlay: show");
  if (!win) createWindow();
  win.show();
  win.focus();
  focusInput();
}

function toggle() {
  if (win && win.isVisible() && win.isFocused()) win.hide();
  else showOverlay();
}

function buildTray() {
  tray = new Tray(nativeImage.createEmpty());
  tray.setTitle("IC");
  tray.setToolTip("Interview Copilot");
  const opacityItem = (label, value) => ({
    label,
    type: "radio",
    checked: Math.abs(idleOpacity - value) < 0.01,
    click: () => {
      idleOpacity = value;
      win?.setOpacity(value);
    },
  });
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Show floating window", click: showOverlay },
      { label: `Show / hide  (${TOGGLE_KEY.replace("CommandOrControl", "⌘").replace("Shift", "⇧").replace(/\+/g, "")})`, click: toggle },
      { label: "Open full app in browser", click: () => shell.openExternal(`http://localhost:${PORT}/${token ? `?t=${token}` : ""}#live`) },
      { type: "separator" },
      { label: "See-through when idle", enabled: false },
      opacityItem("  Light (40%)", 0.4),
      opacityItem("  Medium (60%)", 0.6),
      opacityItem("  Strong (80%)", 0.8),
      opacityItem("  Off (100%)", 1),
      { type: "separator" },
      { label: "Quit overlay", role: "quit" },
    ]),
  );
}

app.whenReady().then(async () => {
  if (process.platform === "darwin") app.dock?.hide(); // behave like an overlay, not a regular app
  try {
    await ensureServer();
  } catch (err) {
    console.error(err.message);
    app.quit();
    return;
  }
  grantSystemAudio();
  ipcMain.on("overlay:show", showOverlay);
  createWindow();
  buildTray();
  if (!globalShortcut.register(TOGGLE_KEY, toggle)) console.warn(`Shortcut ${TOGGLE_KEY} is taken by another app. Set OVERLAY_SHORTCUT in .env.`);
  globalShortcut.register(ASSIST_KEY, () => win?.webContents.executeJavaScript(`window.copilotAssist?.()`).catch(() => {}));
  console.log(`Overlay ready. ${TOGGLE_KEY} shows/hides it, ${ASSIST_KEY} answers what the interviewer just asked.`);
});

app.on("before-quit", () => (quitting = true));
app.on("activate", showOverlay);
app.on("window-all-closed", (e) => e.preventDefault()); // stay in the menu bar; quit from the tray
app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  serverProc?.kill();
});
