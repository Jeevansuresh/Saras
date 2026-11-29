//
//  boardWindow.js — the visual board window (main process side) and the
//  sandboxed saras-card: protocol that serves Claude-written visual cards.
//
//  Card security, in layers:
//   1. The card HTML is served from saras-card://card/<id> with a strict CSP
//      header: inline script/style only, no network (connect-src 'none'), no
//      frames, no forms. Only bundled libraries are loadable: KaTeX, three.js
//      (3D) and Saras's own drawing helpers (src/visuals/cardlib).
//   2. The board frames it with sandbox="allow-scripts" (no same-origin), so it
//      runs in an opaque origin with no access to the board, the preload
//      bridge, storage, popups or top-level navigation.
//   3. The board window itself is sandboxed with no Node, can't open windows,
//      and any frame navigation to anything but file:/saras-card: is cancelled
//      (so a card can't navigate itself to a website either).
//  (A session-wide webRequest filter isn't used: any webRequest listener
//  stalls protocol.handle subresource loads in Electron 33.)
//

const { BrowserWindow, protocol, screen } = require("electron");
const path = require("path");
const fs = require("fs");
const { validateSceneCommand } = require("./sceneProtocol");

const cardScheme = "saras-card";
const nodeModulesDirectory = path.join(__dirname, "..", "..", "node_modules");
// saras-card://lib/<name>/<path> serves files only from these folders.
const cardLibraryDirectories = {
  katex: path.join(nodeModulesDirectory, "katex", "dist"),
  three: path.join(nodeModulesDirectory, "three"),
  saras: path.join(__dirname, "cardlib"),
};
// Inside three/, only the built library and its add-ons are served.
const threeServedFolders = [path.join("build") + path.sep, path.join("examples", "jsm") + path.sep];

/** Whether saras-card://lib/<libraryName>/<relativePath> may be served. */
function isCardLibraryPathAllowed(libraryName, relativePath, { allowThreeD = true } = {}) {
  if (!Object.hasOwn(cardLibraryDirectories, libraryName)) return false;
  if (libraryName !== "three") return true;
  // 3D is opt-in (useVisual3D): when it's off, three.js isn't served at all.
  return allowThreeD && threeServedFolders.some((folder) => relativePath.startsWith(folder));
}
const maximumStoredCards = 24;
const maximumCardBytes = 200_000;

const cardContentSecurityPolicy = [
  "default-src 'none'",
  `script-src 'unsafe-inline' ${cardScheme}:`,
  `style-src 'unsafe-inline' ${cardScheme}:`,
  `font-src ${cardScheme}:`,
  `img-src data: blob: ${cardScheme}:`,
  "connect-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

/** Must run before app "ready". */
function registerCardSchemePrivileges() {
  protocol.registerSchemesAsPrivileged([
    // corsEnabled: cards run in an opaque (sandboxed) origin, and ES module
    // imports of the bundled libraries are CORS requests.
    { scheme: cardScheme, privileges: { standard: true, secure: true, corsEnabled: true } },
  ]);
}

const storedCards = new Map();
let nextCardId = 0;

function storeCard(html) {
  const id = `${Date.now().toString(36)}${(++nextCardId).toString(36)}`;
  storedCards.set(id, String(html).slice(0, maximumCardBytes));
  while (storedCards.size > maximumStoredCards) storedCards.delete(storedCards.keys().next().value);
  return `${cardScheme}://card/${id}`;
}

function cardDocument(bodyHTML) {
  return `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${cardContentSecurityPolicy}">
<link rel="stylesheet" href="${cardScheme}://lib/katex/katex.min.css">
<script type="importmap">{"imports": {"three": "${cardScheme}://lib/three/build/three.module.min.js", "three/addons/": "${cardScheme}://lib/three/examples/jsm/"}}</script>
<script src="${cardScheme}://lib/katex/katex.min.js"></script>
<script src="${cardScheme}://lib/saras/saras-draw.js"></script>
<style>
  html, body { margin: 0; background: transparent; color: #1f2430; }
  body { padding: 12px 16px; font: 15px/1.45 Bahnschrift, "Segoe UI", "Nirmala UI", sans-serif; box-sizing: border-box; }
  svg, canvas, img { max-width: 100%; height: auto; }
</style>
</head><body>
${bodyHTML}
</body></html>`;
}

const contentTypes = { ".css": "text/css", ".js": "text/javascript", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf" };

function textResponse(body, status = 200, contentType = "text/plain; charset=utf-8") {
  return new Response(body, {
    status,
    headers: { "content-type": contentType, "content-security-policy": cardContentSecurityPolicy, "x-content-type-options": "nosniff" },
  });
}

/**
 * Must run after app "ready".
 * @param {{ isThreeDAllowed?: () => boolean }} options  checked on every request
 */
function registerCardProtocol({ isThreeDAllowed = () => true } = {}) {
  protocol.handle(cardScheme, (request) => {
    const url = new URL(request.url);
    if (url.hostname === "scene") {
      if (!isThreeDAllowed()) return textResponse("3D disabled", 403);
      return textResponse(cardDocument('<script type="module" src="saras-card://lib/saras/scene-engine.js"></script>'),200,"text/html; charset=utf-8");
    }
    if (url.hostname === "card") {
      const html = storedCards.get(url.pathname.replace(/^\//, ""));
      return html === undefined ? textResponse("Not found", 404) : textResponse(cardDocument(html), 200, "text/html; charset=utf-8");
    }
    if (url.hostname === "lib") {
      const [, libraryName, ...rest] = decodeURIComponent(url.pathname).split("/");
      const libraryDirectory = cardLibraryDirectories[libraryName];
      if (!libraryDirectory) return textResponse("Not found", 404);
      const relativePath = rest.join(path.sep);
      const filePath = path.resolve(libraryDirectory, relativePath);
      if (!filePath.startsWith(libraryDirectory + path.sep)) return textResponse("Forbidden", 403);
      if (!isCardLibraryPathAllowed(libraryName, relativePath, { allowThreeD: isThreeDAllowed() })) {
        return textResponse("Forbidden", 403);
      }
      try {
        return new Response(fs.readFileSync(filePath), {
          headers: {
            "content-type": contentTypes[path.extname(filePath)] || "application/octet-stream",
            "access-control-allow-origin": "*",
          },
        });
      } catch {
        return textResponse("Not found", 404);
      }
    }
    return textResponse("Not found", 404);
  });
}

/**
 * @param {{ settingsFilePath: string, preloadPath: string, onVisibilityChange?: () => void }} options
 */
function createBoardController({ settingsFilePath, preloadPath, onVisibilityChange = () => {}, avoidBounds = () => null }) {
  let boardWindow = null;
  let saveTimer = null;
  let isQuitting = false;
  let settings = loadSettings();
  /** Everything currently on the board, replayed if the window is recreated. */
  let content = { title: "", items: [] };

  function loadSettings() {
    try {
      const saved = JSON.parse(fs.readFileSync(settingsFilePath, "utf8"));
      return { showBoard: saved.showBoard !== false, bounds: saved.bounds && typeof saved.bounds === "object" ? saved.bounds : null };
    } catch {
      return { showBoard: true, bounds: null };
    }
  }

  function persistNow() {
    try {
      fs.mkdirSync(path.dirname(settingsFilePath), { recursive: true });
      fs.writeFileSync(settingsFilePath, JSON.stringify(settings, null, 2));
    } catch (error) {
      console.warn("⚠️ Could not save board settings:", error.message);
    }
  }

  function saveSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persistNow, 350);
  }

  // Until the page has loaded, items are only recorded; did-finish-load replays them.
  let isPageReady = false;
  // Pre-load the 3D engine in the (hidden) board so the first model starts at once.
  let wantsPrewarm = false;

  function send(channel, payload) {
    if (!isQuitting && isPageReady && boardWindow && !boardWindow.isDestroyed()) {
      boardWindow.webContents.send(channel, payload);
    }
  }

  function boundsFitOnSomeDisplay(bounds) {
    return screen.getAllDisplays().some(({ workArea }) =>
      bounds.x >= workArea.x && bounds.y >= workArea.y &&
      bounds.x + bounds.width <= workArea.x + workArea.width &&
      bounds.y + bounds.height <= workArea.y + workArea.height);
  }

  const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

  function defaultBounds(width, height) {
    // The middle of the cursor's display, clear of the chat window.
    const workArea = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const bounds = {
      x: workArea.x + Math.round((workArea.width - width) / 2),
      y: workArea.y + Math.max(24, Math.round((workArea.height - height) / 2)),
      width,
      height,
    };
    return clearOfChat(bounds, workArea);
  }

  /** Moves the board beside the chat window if it would sit on top of it. */
  function clearOfChat(bounds, workArea = screen.getDisplayMatching(bounds).workArea) {
    const chat = avoidBounds();
    if (!chat || !overlaps(bounds, chat)) return bounds;
    const gap = 24;
    const leftX = chat.x - bounds.width - gap;
    const rightX = chat.x + chat.width + gap;
    if (leftX >= workArea.x + 8) return { ...bounds, x: leftX };
    if (rightX + bounds.width <= workArea.x + workArea.width - 8) return { ...bounds, x: rightX };
    return bounds;
  }

  function replayContent() {
    send("board-reset", { title: content.title });
    for (const item of content.items) send(item.channel, item.payload);
  }

  function ensureWindow() {
    if (isQuitting) return null;
    if (boardWindow && !boardWindow.isDestroyed()) return boardWindow;
    isPageReady = false;
    const saved = settings.bounds;
    const width = Math.max(320, Math.min(900, saved?.width || 480));
    const height = Math.max(240, Math.min(1000, saved?.height || 600));
    const bounds = saved && boundsFitOnSomeDisplay({ ...saved, width, height })
      ? clearOfChat({ x: saved.x, y: saved.y, width, height })
      : defaultBounds(width, height);

    boardWindow = new BrowserWindow({
      ...bounds,
      minWidth: 320,
      minHeight: 240,
      frame: false,
      transparent: true,
      resizable: true,
      movable: true,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      show: false,
      backgroundColor: "#00000000",
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    boardWindow.setAlwaysOnTop(true, "screen-saver");
    // Keep the board out of screenshots so Claude sees the user's screen, not ours.
    boardWindow.setContentProtection(true);

    const contents = boardWindow.webContents;
    const isAllowedURL = (url) => url.startsWith("file:") || url.startsWith(`${cardScheme}:`) || url.startsWith("devtools:");
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    // Surface errors from the board and from Claude-written cards in the terminal.
    contents.on("console-message", (_event, level, message, line, sourceId) => {
      if (level >= 2) console.warn(`🖼️ Board ${level === 3 ? "error" : "warning"}: ${message} (${String(sourceId).slice(0, 48)}:${line})`);
    });
    contents.on("will-navigate", (event) => event.preventDefault());
    contents.on("will-frame-navigate", (event) => {
      if (!isAllowedURL(event.url)) event.preventDefault();
    });

    boardWindow.loadFile(path.join(__dirname, "..", "board.html"));
    const saveBounds = () => {
      if (!boardWindow || boardWindow.isDestroyed()) return;
      settings.bounds = boardWindow.getBounds();
      saveSoon();
    };
    boardWindow.on("move", saveBounds);
    boardWindow.on("resize", saveBounds);
    boardWindow.on("closed", () => {
      boardWindow = null;
      onVisibilityChange();
    });
    contents.on("did-finish-load", () => {
      isPageReady = true;
      if (wantsPrewarm) send("board-prewarm");
      replayContent();
    });
    boardWindow.once("ready-to-show", () => {
      if (boardWindow && !boardWindow.isDestroyed() && content.items.length) {
        showFocused(boardWindow);
        onVisibilityChange();
      }
    });
    return boardWindow;
  }

  // The board takes focus when it appears, so Esc closes it (board.js) once
  // Saras has stopped talking. While Saras talks, the global Esc shortcut in
  // main.js wins and stops the reply instead.
  function showFocused(window) {
    const current = window.getBounds();
    const moved = clearOfChat(current);
    if (moved.x !== current.x) window.setBounds(moved);
    window.show();
    window.focus();
  }

  function show() {
    if (!settings.showBoard) return;
    const window = ensureWindow();
    if (window && isPageReady && !window.isVisible()) {
      showFocused(window);
      onVisibilityChange();
    }
  }

  function addItem(channel, payload) {
    content.items.push({ channel, payload });
    if (!settings.showBoard) return;
    show();
    send(channel, payload);
  }

  return {
    isEnabled: () => settings.showBoard,
    isVisible: () => Boolean(boardWindow && !boardWindow.isDestroyed() && boardWindow.isVisible()),
    webContentsId: () => (boardWindow && !boardWindow.isDestroyed() ? boardWindow.webContents.id : null),
    hasContent: () => content.items.length > 0,

    /** Clears the board for a new explanation. Nothing shows until the first item. */
    reset(title = "") {
      content = { title, items: [] };
      send("board-reset", { title });
    },

    setTitle(title) {
      content.title = title;
      send("board-reset", { title });
      for (const item of content.items) send(item.channel, item.payload);
    },

    addStep(kind, stepContent) {
      addItem("board-step", { kind, content: stepContent });
    },

    addVisual(html, title = "") {
      addItem("board-visual", { url: storeCard(html), title });
    },

    sceneCommand(input) {
      const command = validateSceneCommand(input);
      if (!command) return;
      if (command.op === "begin") {
        content = {title:command.title, items:[]};
        send("board-reset", {title:command.title});
      }
      // Bound replay storage. A new begin clears it; follow-ups preserve it.
      if (content.items.length >= 600) return;
      addItem("board-scene", command);
    },

    /** Creates the board hidden and loads the 3D scene engine into it ahead of time. */
    prewarm() {
      wantsPrewarm = true;
      if (!settings.showBoard) return;
      ensureWindow();
      send("board-prewarm");
    },

    /** Tells the newest card to play its next animation phase (not replayed). */
    cue(name = "") {
      send("board-cue", { name });
    },

    hide() {
      if (boardWindow && !boardWindow.isDestroyed() && boardWindow.isVisible()) {
        boardWindow.hide();
        onVisibilityChange();
      }
    },

    setEnabled(enabled) {
      settings.showBoard = enabled;
      saveSoon();
      if (!enabled) {
        if (boardWindow && !boardWindow.isDestroyed()) boardWindow.destroy();
        boardWindow = null;
        isPageReady = false;
      } else if (content.items.length) {
        show();
      }
    },

    /** Re-homes the board if its display was unplugged. */
    keepOnScreen() {
      if (!boardWindow || boardWindow.isDestroyed()) return;
      const bounds = boardWindow.getBounds();
      if (!boundsFitOnSomeDisplay(bounds)) boardWindow.setBounds(defaultBounds(bounds.width, bounds.height));
    },

    shutdown() {
      isQuitting = true;
      clearTimeout(saveTimer);
      if (boardWindow && !boardWindow.isDestroyed()) settings.bounds = boardWindow.getBounds();
      persistNow();
    },
  };
}

module.exports = { registerCardSchemePrivileges, registerCardProtocol, createBoardController, isCardLibraryPathAllowed, cardScheme };
