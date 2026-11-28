//
//  main.js — Saras (Electron main process)
//
//  Saras desktop companion for Windows. Owns the tray icon, the
//  transparent cursor overlays (one per display), the global push-to-talk
//  hook (hold Ctrl + Alt), screen capture, the Claude request, and the
//  pipeline that ties them together:
//
//    hold Ctrl+Alt → record mic → release → Sarvam speech-to-text (Tamil +
//    English) → screenshot all displays → Claude → speak the reply with
//    Sarvam text-to-speech (Windows voice as fallback) → fly the blue buddy
//    to [POINT:x,y]. All network calls go through the Worker.
//
//  All API calls go through the Saras Cloudflare Worker (./worker), so
//  no API keys live in this app.
//

const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  screen,
  desktopCapturer,
  ipcMain,
  globalShortcut,
  nativeImage,
  session,
} = require("electron");
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const { uIOhook, UiohookKey } = require("uiohook-napi");
const { companionVoiceResponseSystemPrompt } = require("./systemPrompt");
const { parsePointingCoordinates } = require("./pointParsing");

// MARK: - Configuration

const defaultConfiguration = {
  // Local `wrangler dev` by default. Point this at your deployed
  // https://<name>.<subdomain>.workers.dev URL once the Worker is deployed.
  workerBaseURL: "http://127.0.0.1:8787",
  model: "claude-opus-5-5",
  // Low effort keeps voice replies snappy.
  effort: "low",
  // Extended thinking adds seconds before the first word; off for voice.
  useThinking: false,
  showSarasAlways: true,
  // Sarvam speech-to-text: saaras:v4 in codemix mode keeps Tamil words in
  // Tamil script and English words in English ("unknown" = auto-detect).
  speechToTextModel: "saaras:v4",
  speechToTextMode: "codemix",
  speechToTextLanguageCode: "ta-IN",
  // Stream the mic to Sarvam real-time speech-to-text while the keys are held,
  // so the transcript is ready right after release. The WAV upload stays as
  // the fallback.
  useLiveTranscription: true,
  // Sarvam text-to-speech (bulbul). Replies with Tamil script use ta-IN,
  // English-only replies use en-IN.
  textToSpeechModel: "bulbul:v3",
  textToSpeechSpeaker: "shubh",
  textToSpeechPace: 1.05,
};

const configurationFilePath = path.join(__dirname, "..", "config.json");
const captionSettingsFilePath = path.join(app.getPath("userData"), "captions.json");

function loadConfiguration() {
  try {
    const fileContents = fs.readFileSync(configurationFilePath, "utf8");
    return { ...defaultConfiguration, ...JSON.parse(fileContents) };
  } catch {
    return { ...defaultConfiguration };
  }
}

function saveConfiguration() {
  try {
    fs.writeFileSync(configurationFilePath, JSON.stringify(configuration, null, 2));
  } catch (error) {
    console.warn("⚠️ Could not save config.json:", error.message);
  }
}

const configuration = loadConfiguration();
if (process.env.SARAS_WORKER_URL) {
  configuration.workerBaseURL = process.env.SARAS_WORKER_URL;
}
configuration.workerBaseURL = configuration.workerBaseURL.replace(/\/+$/, "");

const availableModels = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
];

// MARK: - App State

/** idle | listening | processing | responding */
let voiceState = "idle";
/** Last 10 exchanges, text only (screenshots are not replayed). */
let conversationHistory = [];
let currentResponseAbortController = null;
let isTextToSpeechPlaying = false;
let transientHideTimer = null;
let areOverlaysVisible = false;
let statusBubbleText = "";
let statusBubbleClearTimer = null;
let latestAudioLevel = 0;
let captionWindow = null;
let captionSettings = { showCaptions: true, bounds: null };
let captionSaveTimer = null;
let captionSpeechTimer = null;
let captionHideTimer = null;
let activeCaptionText = "";
let activeCaptionVisibleCharacters = 0;
let activeTurn = null;
let nextTurnId = 0;
let hasLoggedEscapeShortcutUnavailable = false;
let areaSelectionWindows = [];
let areaSelectionActive = false;
let areaSelectionSessionId = 0;
let activeAreaSelectionDisplayId = null;
let nextAreaSelectionSessionId = 0;
let nextAnnotationComposeId = 0;
let areaSelectionRestoreOverlays = false;
let selectedAreaCapturePromise = null;
let pendingSelectedArea = null;
let selectedAreaChipWindow = null;
let lastSelectedAreaChipPositionAt = 0;
let hasLoggedAreaHotkeyUnavailable = false;
captionSettings = loadCaptionSettings();

let tray = null;
let audioEngineWindow = null;
let askByTypingWindow = null;
/** @type {{ window: BrowserWindow, displayBounds: Electron.Rectangle }[]} */
let overlayWindows = [];

// Resolves with the finished push-to-talk recording ({ wavBytes, recordedSeconds }) or null.
let resolvePendingRecording = null;
let pushToTalkSessionCounter = 0;

/** Set once quitting starts, so nothing new touches windows that are closing. */
let isAppQuitting = false;
let buddyAnimationInterval = null;

/** Sends to the hidden audio window only while it still exists. */
function sendToAudioEngine(channel, payload) {
  if (isAppQuitting || !audioEngineWindow || audioEngineWindow.isDestroyed()) return;
  audioEngineWindow.webContents.send(channel, payload);
}

function loadCaptionSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(captionSettingsFilePath, "utf8"));
    return {
      showCaptions: saved.showCaptions !== false,
      bounds: saved.bounds && typeof saved.bounds === "object" ? saved.bounds : null,
    };
  } catch {
    return { showCaptions: true, bounds: null };
  }
}

function saveCaptionSettings() {
  clearTimeout(captionSaveTimer);
  captionSaveTimer = setTimeout(() => {
    persistCaptionSettingsNow();
  }, 350);
}

function persistCaptionSettingsNow() {
  try {
    fs.mkdirSync(path.dirname(captionSettingsFilePath), { recursive: true });
    fs.writeFileSync(captionSettingsFilePath, JSON.stringify(captionSettings, null, 2));
  } catch (error) {
    console.warn("⚠️ Could not save caption settings:", error.message);
  }
}

function sendToCaptionWindow(channel, payload) {
  if (!isAppQuitting && captionWindow && !captionWindow.isDestroyed()) {
    captionWindow.webContents.send(channel, payload);
  }
}

function createCaptionWindow() {
  if (!captionSettings.showCaptions || isAppQuitting || (captionWindow && !captionWindow.isDestroyed())) return;
  const saved = captionSettings.bounds;
  const display = saved && screen.getAllDisplays().find(({ workArea }) =>
    saved.x >= workArea.x && saved.y >= workArea.y &&
    saved.x + saved.width <= workArea.x + workArea.width &&
    saved.y + saved.height <= workArea.y + workArea.height
  );
  const workArea = (display || screen.getPrimaryDisplay()).workArea;
  const width = Math.max(240, Math.min(760, saved?.width || 360));
  const height = Math.max(80, Math.min(520, saved?.height || 150));
  const bounds = display
    ? { x: saved.x, y: saved.y, width, height }
    : { x: workArea.x + workArea.width - width - 28, y: workArea.y + workArea.height - height - 40, width, height };

  captionWindow = new BrowserWindow({
    ...bounds,
    minWidth: 240,
    minHeight: 80,
    maxWidth: 760,
    maxHeight: 520,
    frame: false,
    transparent: true,
    resizable: true,
    movable: true,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    show: false,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  captionWindow.setAlwaysOnTop(true, "screen-saver");
  captionWindow.setContentProtection(true);
  captionWindow.loadFile(path.join(__dirname, "caption.html"));
  captionWindow.on("move", () => {
    captionSettings.bounds = captionWindow.getBounds();
    saveCaptionSettings();
  });
  captionWindow.on("resize", () => {
    captionSettings.bounds = captionWindow.getBounds();
    saveCaptionSettings();
  });
  captionWindow.on("closed", () => { captionWindow = null; });
  captionWindow.once("ready-to-show", () => {
    if (!captionWindow || captionWindow.isDestroyed()) return;
    if (activeCaptionText && captionSettings.showCaptions) {
      captionWindow.showInactive();
      sendToCaptionWindow("caption-show", { text: activeCaptionText, visibleCharacters: activeCaptionVisibleCharacters });
    }
  });
}

function keepCaptionWindowOnScreen() {
  if (!captionWindow || captionWindow.isDestroyed()) return;
  const bounds = captionWindow.getBounds();
  const workArea = screen.getAllDisplays().some(({ workArea }) =>
    bounds.x >= workArea.x && bounds.y >= workArea.y &&
    bounds.x + bounds.width <= workArea.x + workArea.width &&
    bounds.y + bounds.height <= workArea.y + workArea.height
  );
  if (workArea) return;
  const primary = screen.getPrimaryDisplay().workArea;
  const width = Math.min(bounds.width, primary.width);
  const height = Math.min(bounds.height, primary.height);
  captionWindow.setBounds({
    x: primary.x + Math.max(0, Math.min(primary.width - width, primary.width - width - 28)),
    y: primary.y + Math.max(0, Math.min(primary.height - height, primary.height - height - 40)),
    width,
    height,
  });
}

function refreshDisplayWindows() {
  createOverlayWindows();
  keepCaptionWindowOnScreen();
}

function hideCaptionImmediately() {
  clearTimeout(captionHideTimer);
  clearInterval(captionSpeechTimer);
  activeCaptionText = "";
  activeCaptionVisibleCharacters = 0;
  sendToCaptionWindow("caption-hide");
}

function startCaptionSpeech(text, estimatedDurationMs) {
  hideCaptionImmediately();
  const displayText = String(text || "").replace(/\[POINT:[^\]]*\]/g, "").trim();
  if (!displayText || !captionSettings.showCaptions) return;
  activeCaptionText = displayText;
  activeCaptionVisibleCharacters = 0;
  createCaptionWindow();
  if (captionWindow && !captionWindow.isDestroyed()) {
    captionWindow.showInactive();
    sendToCaptionWindow("caption-show", { text: displayText, visibleCharacters: 0 });
  }
  clearInterval(captionSpeechTimer);
  if (estimatedDurationMs) {
    const duration = Math.max(1000, estimatedDurationMs);
    const startedAt = Date.now();
    captionSpeechTimer = setInterval(() => {
      const progress = Math.min(1, (Date.now() - startedAt) / duration);
      updateCaptionProgress(Math.ceil(displayText.length * progress));
      if (progress >= 1) clearInterval(captionSpeechTimer);
    }, 60);
  }
}

/** Grows the caption text while a streamed reply is still arriving. */
function extendCaptionText(text) {
  if (!activeCaptionText || !captionSettings.showCaptions) return;
  activeCaptionText = String(text || "").trim();
  sendToCaptionWindow("caption-show", { text: activeCaptionText, visibleCharacters: activeCaptionVisibleCharacters });
}

function updateCaptionProgress(visibleCharacters) {
  if (!activeCaptionText) return;
  activeCaptionVisibleCharacters = Math.max(activeCaptionVisibleCharacters,
    Math.min(activeCaptionText.length, Math.floor(visibleCharacters || 0)));
  sendToCaptionWindow("caption-progress", { visibleCharacters: activeCaptionVisibleCharacters });
}

function finishCaptionSpeech() {
  clearInterval(captionSpeechTimer);
  activeCaptionVisibleCharacters = activeCaptionText.length;
  sendToCaptionWindow("caption-progress", { visibleCharacters: activeCaptionVisibleCharacters });
  clearTimeout(captionHideTimer);
  captionHideTimer = setTimeout(hideCaptionImmediately, 2000);
}

// MARK: - Buddy Animation State (computed here, rendered by overlays)
//
// The buddy position lives in the main process so every per-display overlay
// draws the exact same buddy. Each overlay subtracts its own display origin.

const buddyCursorOffset = { x: 16, y: 18 };
let buddyPosition = null;
let buddyHeadingRadians = 0;
/**
 * Active pointing animation, or null.
 * { phase: "flyingToTarget" | "holdingAtTarget" | "flyingBack",
 *   phaseStartTime, startPoint, targetPoint, label }
 */
let activePointingAnimation = null;

const flyToTargetDurationMs = 900;
const holdAtTargetDurationMs = 3200;
const flyBackDurationMs = 700;

// MARK: - Overlay Windows

function createOverlayWindows() {
  for (const { window } of overlayWindows) {
    if (!window.isDestroyed()) window.destroy();
  }
  overlayWindows = [];

  for (const display of screen.getAllDisplays()) {
    const displayBounds = display.bounds;
    const overlayWindow = new BrowserWindow({
      x: displayBounds.x,
      y: displayBounds.y,
      width: displayBounds.width,
      height: displayBounds.height,
      transparent: true,
      frame: false,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      show: false,
      backgroundColor: "#00000000",
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });

    // Click-through, above everything, and excluded from screen capture so
    // Claude sees the user's screen without our buddy drawn on top of it.
    overlayWindow.setIgnoreMouseEvents(true);
    overlayWindow.setAlwaysOnTop(true, "screen-saver");
    overlayWindow.setContentProtection(true);
    overlayWindow.loadFile(path.join(__dirname, "overlay.html"), {
      query: {
        originX: String(displayBounds.x),
        originY: String(displayBounds.y),
      },
    });
    overlayWindow.once("ready-to-show", () => {
      // Bounds can drift on mixed-DPI setups during creation; re-pin them.
      overlayWindow.setBounds(displayBounds);
      if (areOverlaysVisible) overlayWindow.showInactive();
    });

    overlayWindows.push({ window: overlayWindow, displayBounds });
  }
}

function showOverlays() {
  clearTimeout(transientHideTimer);
  if (areOverlaysVisible) return;
  areOverlaysVisible = true;
  for (const { window } of overlayWindows) {
    if (!window.isDestroyed()) window.showInactive();
  }
}

function hideOverlays() {
  areOverlaysVisible = false;
  for (const { window } of overlayWindows) {
    if (!window.isDestroyed()) window.hide();
  }
}

/**
 * In transient mode ("Show Saras" off), fade the buddy out one second after
 * the interaction fully finishes: no speech playing, no pointing animation.
 */
function scheduleTransientHideIfNeeded() {
  if (configuration.showSarasAlways) return;
  clearTimeout(transientHideTimer);
  transientHideTimer = setTimeout(function checkIfInteractionFinished() {
    const isInteractionStillRunning =
      voiceState !== "idle" || isTextToSpeechPlaying || activePointingAnimation !== null;
    if (isInteractionStillRunning) {
      transientHideTimer = setTimeout(checkIfInteractionFinished, 250);
      return;
    }
    transientHideTimer = setTimeout(() => {
      if (!configuration.showSarasAlways && voiceState === "idle") hideOverlays();
    }, 1000);
  }, 250);
}

function setVoiceState(newVoiceState) {
  voiceState = newVoiceState;
  if (voiceState === "idle" && activeTurn && !activeTurn.cancelled) {
    activeTurn = null;
    currentResponseAbortController = null;
  }
  updateEscapeShortcut();
  refreshTrayMenu();
}

function isCurrentTurn(turn) {
  return activeTurn?.id === turn.id && !turn.cancelled;
}

function updateEscapeShortcut() {
  const shouldRegister = !isAppQuitting && (areaSelectionActive || (activeTurn &&
    !activeTurn.cancelled && (voiceState === "processing" || voiceState === "responding")));
  if (!shouldRegister) {
    globalShortcut.unregister("Escape");
    return;
  }
  if (!globalShortcut.isRegistered("Escape") && !globalShortcut.register("Escape", handleEscapeShortcut) &&
      !hasLoggedEscapeShortcutUnavailable) {
    hasLoggedEscapeShortcutUnavailable = true;
    console.warn("⚠️ Could not register Stop with Esc; another app may own the Escape shortcut.");
  }
}

function handleEscapeShortcut() {
  if (areaSelectionActive) cancelAreaSelection();
  else cancelCurrentReply();
}

function registerAreaSelectionHotkey() {
  if (!globalShortcut.register("Control+Alt+Shift+S", beginAreaSelection) && !hasLoggedAreaHotkeyUnavailable) {
    hasLoggedAreaHotkeyUnavailable = true;
    console.warn("⚠️ Could not register Ctrl+Alt+Shift+S for area selection; another app may own the shortcut.");
  }
}

function cancelCurrentReply() {
  const turn = activeTurn;
  if (!turn || turn.cancelled || (voiceState !== "processing" && voiceState !== "responding")) return;

  turn.cancelled = true;
  currentResponseAbortController?.abort();
  currentResponseAbortController = null;
  if (turn.historyEntry) {
    turn.historyEntry.assistantResponse = "";
  } else {
    conversationHistory.push({ userTranscript: turn.userTranscript, assistantResponse: "" });
    if (conversationHistory.length > 10) conversationHistory = conversationHistory.slice(-10);
  }
  activeTurn = null;
  stopAllSpeech();
  hideCaptionImmediately();
  activePointingAnimation = null;
  statusBubbleText = "";
  setVoiceState("idle");
  scheduleTransientHideIfNeeded();
}

function restoreOverlaysAfterAreaSelection() {
  if (pendingSelectedArea || (areaSelectionRestoreOverlays && (configuration.showSarasAlways || voiceState !== "idle"))) {
    showOverlays();
  }
  areaSelectionRestoreOverlays = false;
  if (pendingSelectedArea) showSelectedAreaChip();
}

function closeAreaSelectionWindows() {
  for (const window of areaSelectionWindows) {
    if (!window.isDestroyed()) window.destroy();
  }
  areaSelectionWindows = [];
}

function cancelAreaSelection() {
  if (!areaSelectionActive) return;
  areaSelectionActive = false;
  areaSelectionSessionId = 0;
  activeAreaSelectionDisplayId = null;
  closeAreaSelectionWindows();
  globalShortcut.unregister("Return");
  globalShortcut.unregister("Control+Z");
  updateEscapeShortcut();
  restoreOverlaysAfterAreaSelection();
  refreshTrayMenu();
}

function beginAreaSelection() {
  if (isAppQuitting || areaSelectionActive || selectedAreaCapturePromise) return;
  areaSelectionActive = true;
  areaSelectionSessionId = ++nextAreaSelectionSessionId;
  const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  activeAreaSelectionDisplayId = String(cursorDisplay.id);
  areaSelectionRestoreOverlays = areOverlaysVisible;
  if (selectedAreaChipWindow && !selectedAreaChipWindow.isDestroyed()) selectedAreaChipWindow.hide();
  updateEscapeShortcut();

  for (const display of screen.getAllDisplays()) {
    const selectionWindow = new BrowserWindow({
      ...display.bounds,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      show: false,
      backgroundColor: "#00000000",
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    selectionWindow.displayId = String(display.id);
    selectionWindow.selectionSessionId = String(areaSelectionSessionId);
    selectionWindow.setAlwaysOnTop(true, "screen-saver");
    selectionWindow.setContentProtection(true);
    selectionWindow.setIgnoreMouseEvents(false);
    selectionWindow.loadFile(path.join(__dirname, "area-selection.html"), {
      query: {
        displayId: String(display.id),
        selectionId: String(areaSelectionSessionId),
        active: String(display.id) === activeAreaSelectionDisplayId ? "true" : "false",
      },
    });
    selectionWindow.once("ready-to-show", () => {
      if (areaSelectionActive && !selectionWindow.isDestroyed()) selectionWindow.showInactive();
    });
    areaSelectionWindows.push(selectionWindow);
  }
  globalShortcut.register("Return", () => {
    const activeWindow = areaSelectionWindows.find((window) => !window.isDestroyed() && window.displayId === activeAreaSelectionDisplayId);
    activeWindow?.webContents.send("selection-confirm", { selectionId: String(areaSelectionSessionId) });
  });
  globalShortcut.register("Control+Z", () => {
    const activeWindow = areaSelectionWindows.find((window) => !window.isDestroyed() && window.displayId === activeAreaSelectionDisplayId);
    activeWindow?.webContents.send("selection-undo", { selectionId: String(areaSelectionSessionId) });
  });
  if (areaSelectionRestoreOverlays) showOverlays();
  refreshTrayMenu();
}

function discardSelectedArea() {
  pendingSelectedArea = null;
  if (selectedAreaChipWindow && !selectedAreaChipWindow.isDestroyed()) selectedAreaChipWindow.destroy();
  selectedAreaChipWindow = null;
}

function showSelectedAreaChip() {
  if (!pendingSelectedArea || isAppQuitting) return;
  if (selectedAreaChipWindow && !selectedAreaChipWindow.isDestroyed()) {
    selectedAreaChipWindow.showInactive();
    return;
  }
  selectedAreaChipWindow = new BrowserWindow({
    width: 164,
    height: 48,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    show: false,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  selectedAreaChipWindow.setAlwaysOnTop(true, "screen-saver");
  selectedAreaChipWindow.setContentProtection(true);
  selectedAreaChipWindow.loadFile(path.join(__dirname, "selected-area-chip.html"));
  selectedAreaChipWindow.on("closed", () => { selectedAreaChipWindow = null; });
  selectedAreaChipWindow.once("ready-to-show", () => {
    if (selectedAreaChipWindow && !selectedAreaChipWindow.isDestroyed() && pendingSelectedArea) {
      updateSelectedAreaChipPosition();
      selectedAreaChipWindow.showInactive();
    }
  });
}

function updateSelectedAreaChipPosition() {
  if (!pendingSelectedArea || !selectedAreaChipWindow || selectedAreaChipWindow.isDestroyed() || !buddyPosition) return;
  if (Date.now() - lastSelectedAreaChipPositionAt < 40) return;
  lastSelectedAreaChipPositionAt = Date.now();
  const display = screen.getDisplayNearestPoint(buddyPosition);
  const area = display.workArea;
  const { width, height } = selectedAreaChipWindow.getBounds();
  const x = Math.max(area.x, Math.min(area.x + area.width - width, Math.round(buddyPosition.x + 26)));
  const y = Math.max(area.y, Math.min(area.y + area.height - height, Math.round(buddyPosition.y + 24)));
  const bounds = selectedAreaChipWindow.getBounds();
  if (bounds.x !== x || bounds.y !== y) selectedAreaChipWindow.setPosition(x, y, false);
}

function showStatusBubble(text, durationMs = 6000) {
  statusBubbleText = text;
  clearTimeout(statusBubbleClearTimer);
  statusBubbleClearTimer = setTimeout(() => {
    statusBubbleText = "";
  }, durationMs);
}

// MARK: - Animation Loop

function easeInOutCubic(progress) {
  return progress < 0.5 ? 4 * progress * progress * progress : 1 - Math.pow(-2 * progress + 2, 3) / 2;
}

/** Point on a quadratic bezier that arcs upward between start and end. */
function pointOnArc(startPoint, endPoint, progress) {
  const distance = Math.hypot(endPoint.x - startPoint.x, endPoint.y - startPoint.y);
  const controlPoint = {
    x: (startPoint.x + endPoint.x) / 2,
    y: Math.min(startPoint.y, endPoint.y) - Math.min(220, distance * 0.35),
  };
  const inverse = 1 - progress;
  return {
    x: inverse * inverse * startPoint.x + 2 * inverse * progress * controlPoint.x + progress * progress * endPoint.x,
    y: inverse * inverse * startPoint.y + 2 * inverse * progress * controlPoint.y + progress * progress * endPoint.y,
  };
}

function startPointingAnimation(targetPoint, label) {
  activePointingAnimation = {
    phase: "flyingToTarget",
    phaseStartTime: Date.now(),
    startPoint: { ...buddyPosition },
    targetPoint,
    label: label || "",
  };
}

function stepBuddyAnimation() {
  const cursorPoint = screen.getCursorScreenPoint();
  const restingPoint = { x: cursorPoint.x + buddyCursorOffset.x, y: cursorPoint.y + buddyCursorOffset.y };
  if (!buddyPosition) buddyPosition = { ...restingPoint };

  const previousPosition = { ...buddyPosition };
  let pointingLabel = "";

  if (activePointingAnimation) {
    const animation = activePointingAnimation;
    const elapsedMs = Date.now() - animation.phaseStartTime;

    if (animation.phase === "flyingToTarget") {
      const progress = Math.min(1, elapsedMs / flyToTargetDurationMs);
      buddyPosition = pointOnArc(animation.startPoint, animation.targetPoint, easeInOutCubic(progress));
      if (progress >= 1) {
        animation.phase = "holdingAtTarget";
        animation.phaseStartTime = Date.now();
      }
    } else if (animation.phase === "holdingAtTarget") {
      buddyPosition = { ...animation.targetPoint };
      pointingLabel = animation.label;
      if (elapsedMs >= holdAtTargetDurationMs) {
        animation.phase = "flyingBack";
        animation.phaseStartTime = Date.now();
      }
    } else if (animation.phase === "flyingBack") {
      const progress = Math.min(1, elapsedMs / flyBackDurationMs);
      buddyPosition = pointOnArc(animation.targetPoint, restingPoint, easeInOutCubic(progress));
      if (progress >= 1) activePointingAnimation = null;
    }
  } else {
    // Follow the cursor with a little springy lag.
    buddyPosition.x += (restingPoint.x - buddyPosition.x) * 0.35;
    buddyPosition.y += (restingPoint.y - buddyPosition.y) * 0.35;
  }

  // Face the direction of travel while flying; point up-left like a cursor at rest.
  const movementX = buddyPosition.x - previousPosition.x;
  const movementY = buddyPosition.y - previousPosition.y;
  const isFlying = activePointingAnimation && activePointingAnimation.phase !== "holdingAtTarget";
  const targetHeadingRadians = isFlying && Math.hypot(movementX, movementY) > 1
    ? Math.atan2(movementY, movementX) + Math.PI * 0.75
    : 0;
  buddyHeadingRadians += (targetHeadingRadians - buddyHeadingRadians) * 0.25;

  updateSelectedAreaChipPosition();
  if (!areOverlaysVisible) return;

  const frame = {
    buddyX: buddyPosition.x,
    buddyY: buddyPosition.y,
    headingRadians: buddyHeadingRadians,
    // Show the triangle (not the spinner) while it flies to point at something.
    voiceState: activePointingAnimation && voiceState === "processing" ? "idle" : voiceState,
    audioLevel: latestAudioLevel,
    pointingLabel,
    statusBubbleText,
  };
  for (const { window } of overlayWindows) {
    if (!isAppQuitting && !window.isDestroyed()) window.webContents.send("overlay-frame", frame);
  }
}

// MARK: - Worker Requests

/**
 * Sends a push-to-talk WAV recording to Sarvam speech-to-text via the Worker
 * and returns the transcript text.
 */
/** WebSocket URL of the Worker's real-time speech-to-text relay, or null when off. */
function buildLiveTranscriptionURL() {
  if (!configuration.useLiveTranscription) return null;
  const workerURL = new URL(configuration.workerBaseURL);
  workerURL.protocol = workerURL.protocol === "https:" ? "wss:" : "ws:";
  workerURL.pathname = `${workerURL.pathname.replace(/\/$/, "")}/transcribe-stream`;
  workerURL.search = new URLSearchParams({
    language_code: configuration.speechToTextLanguageCode,
    model: configuration.speechToTextModel,
    mode: configuration.speechToTextMode,
    endpointing: "manual",
    encoding: "linear16",
    sample_rate: "16000",
  }).toString();
  return workerURL.toString();
}

async function transcribeRecordingWithSarvam(wavBytes) {
  const multipartForm = new FormData();
  multipartForm.append("file", new Blob([wavBytes], { type: "audio/wav" }), "speech.wav");
  multipartForm.append("model", configuration.speechToTextModel);
  multipartForm.append("mode", configuration.speechToTextMode);
  multipartForm.append("language_code", configuration.speechToTextLanguageCode);

  const response = await fetch(`${configuration.workerBaseURL}/transcribe`, {
    method: "POST",
    body: multipartForm,
    signal: AbortSignal.timeout(30000),
  });
  const responseText = await response.text();
  if (!response.ok) {
    throw new Error(`speech-to-text failed (HTTP ${response.status}): ${responseText.slice(0, 200)}`);
  }
  return (JSON.parse(responseText).transcript || "").trim();
}

/**
 * Streams a Claude reply through the Worker's /chat route.
 *
 * Uses raw fetch instead of the Anthropic SDK on purpose: the Worker is a
 * pass-through proxy at /chat (not /v1/messages) that holds the API key, so
 * the app builds the Messages API body itself, exactly like the Mac client.
 */
async function streamClaudeResponse({ labeledImages, userPrompt, abortSignal, selectedArea = false, annotatedArea = false, onTextDelta = null }) {
  const currentUserContentBlocks = [];
  for (const labeledImage of labeledImages) {
    currentUserContentBlocks.push({
      type: "image",
      source: { type: "base64", media_type: labeledImage.mediaType || "image/jpeg", data: labeledImage.base64Image || labeledImage.base64JPEG },
    });
    currentUserContentBlocks.push({ type: "text", text: labeledImage.label });
  }
  currentUserContentBlocks.push({ type: "text", text: userPrompt });

  const messages = [];
  for (const exchange of conversationHistory) {
    messages.push({ role: "user", content: exchange.userTranscript });
    messages.push({ role: "assistant", content: exchange.assistantResponse });
  }
  messages.push({ role: "user", content: currentUserContentBlocks });

  const requestBody = {
    model: configuration.model,
    max_tokens: 8000,
    stream: true,
    system: companionVoiceResponseSystemPrompt,
    output_config: { effort: configuration.effort },
    messages,
  };
  if (configuration.useThinking) requestBody.thinking = { type: "adaptive" };
  if (selectedArea) requestBody.selected_area = true;
  if (annotatedArea) requestBody.annotated_area = true;

  const requestJSON = JSON.stringify(requestBody);

  const response = await fetch(`${configuration.workerBaseURL}/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: requestJSON,
    signal: abortSignal,
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`Claude API error (HTTP ${response.status}): ${errorBody.slice(0, 300)}`);
  }

  // Parse the SSE stream. Only text deltas are spoken; thinking deltas are ignored.
  const streamReader = response.body.getReader();
  const textDecoder = new TextDecoder();
  let unparsedStreamText = "";
  let accumulatedResponseText = "";
  let stopReason = null;

  while (true) {
    const { done, value } = await streamReader.read();
    if (done) break;
    unparsedStreamText += textDecoder.decode(value, { stream: true });

    const completeLines = unparsedStreamText.split("\n");
    unparsedStreamText = completeLines.pop();

    for (const line of completeLines) {
      if (!line.startsWith("data: ")) continue;
      let eventPayload;
      try {
        eventPayload = JSON.parse(line.slice(6));
      } catch {
        continue;
      }
      if (eventPayload.type === "content_block_delta" && eventPayload.delta?.type === "text_delta") {
        accumulatedResponseText += eventPayload.delta.text;
        onTextDelta?.(accumulatedResponseText);
      } else if (eventPayload.type === "message_delta" && eventPayload.delta?.stop_reason) {
        stopReason = eventPayload.delta.stop_reason;
      } else if (eventPayload.type === "error") {
        throw new Error(`Claude stream error: ${JSON.stringify(eventPayload.error)}`);
      }
    }
  }

  return { responseText: accumulatedResponseText, stopReason };
}

// Sarvam accepts up to 2,500 characters per request; stay well under it.
const maximumTextToSpeechCharactersPerRequest = 1500;
const tamilScriptPattern = /[஀-௿]/;

/** Splits a reply into sentence-aligned chunks under the per-request limit. */
function splitTextForTextToSpeech(text) {
  const sentences = text.match(/[^.!?\n]+[.!?]*\s*/g) || [text];
  const chunks = [];
  let currentChunk = "";
  for (const sentence of sentences) {
    if ((currentChunk + sentence).length > maximumTextToSpeechCharactersPerRequest && currentChunk) {
      chunks.push(currentChunk.trim());
      currentChunk = "";
    }
    // A single very long "sentence" gets hard-split.
    let remainingSentence = sentence;
    while (remainingSentence.length > maximumTextToSpeechCharactersPerRequest) {
      chunks.push(remainingSentence.slice(0, maximumTextToSpeechCharactersPerRequest));
      remainingSentence = remainingSentence.slice(maximumTextToSpeechCharactersPerRequest);
    }
    currentChunk += remainingSentence;
  }
  if (currentChunk.trim()) chunks.push(currentChunk.trim());
  return chunks;
}

/** Returns decoded MP3 audio chunks for one piece of text. */
async function fetchSarvamSpeechAudio(text, languageCode, abortSignal) {
  const timeoutSignal = AbortSignal.timeout(30000);
  const requestSignal = abortSignal ? AbortSignal.any([abortSignal, timeoutSignal]) : timeoutSignal;
  const response = await fetch(`${configuration.workerBaseURL}/tts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      text,
      language_code: languageCode,
      model: configuration.textToSpeechModel,
      speaker: configuration.textToSpeechSpeaker,
      pace: configuration.textToSpeechPace,
      output_audio_codec: "mp3",
      enable_preprocessing: true,
    }),
    signal: requestSignal,
  });
  const responseText = await response.text();
  if (!response.ok) {
    throw new Error(`text-to-speech failed (HTTP ${response.status}): ${responseText.slice(0, 200)}`);
  }
  const base64AudioChunks = JSON.parse(responseText).audios || [];
  if (base64AudioChunks.length === 0) throw new Error("text-to-speech returned no audio");
  return base64AudioChunks.map((base64Audio) => new Uint8Array(Buffer.from(base64Audio, "base64")));
}

// MARK: - Screen Capture

/**
 * Captures every display as a JPEG (longest side 1280px), cursor display
 * first, labeled the same way the Mac app labels them so the system prompt's
 * "primary focus" / ":screenN" conventions carry over unchanged.
 */
async function captureAllScreensAsJPEG() {
  const cursorPoint = screen.getCursorScreenPoint();
  const cursorDisplay = screen.getDisplayNearestPoint(cursorPoint);
  const allDisplays = screen.getAllDisplays();

  const screenSources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: { width: 1280, height: 1280 },
  });

  const sortedDisplays = [...allDisplays].sort((displayA, displayB) => {
    if (displayA.id === cursorDisplay.id) return -1;
    if (displayB.id === cursorDisplay.id) return 1;
    return 0;
  });

  const capturedScreens = [];
  sortedDisplays.forEach((display, displayIndex) => {
    const matchingSource =
      screenSources.find((source) => source.display_id === String(display.id)) ||
      screenSources[allDisplays.indexOf(display)];
    if (!matchingSource || matchingSource.thumbnail.isEmpty()) return;

    const screenshotSize = matchingSource.thumbnail.getSize();
    const isCursorScreen = display.id === cursorDisplay.id;

    let screenLabel;
    if (sortedDisplays.length === 1) {
      screenLabel = "user's screen (cursor is here)";
    } else if (isCursorScreen) {
      screenLabel = `screen ${displayIndex + 1} of ${sortedDisplays.length} — cursor is on this screen (primary focus)`;
    } else {
      screenLabel = `screen ${displayIndex + 1} of ${sortedDisplays.length} — secondary screen`;
    }

    capturedScreens.push({
      base64Image: matchingSource.thumbnail.toJPEG(80).toString("base64"),
      mediaType: "image/jpeg",
      label: `${screenLabel} (image dimensions: ${screenshotSize.width}x${screenshotSize.height} pixels)`,
      isCursorScreen,
      displayBounds: display.bounds,
      screenshotWidthInPixels: screenshotSize.width,
      screenshotHeightInPixels: screenshotSize.height,
      pointMapping: {
        imageWidth: screenshotSize.width,
        imageHeight: screenshotSize.height,
        sourceWidth: screenshotSize.width,
        sourceHeight: screenshotSize.height,
        originX: 0,
        originY: 0,
        pixelPerDipX: screenshotSize.width / display.bounds.width,
        pixelPerDipY: screenshotSize.height / display.bounds.height,
      },
    });
  });

  if (capturedScreens.length === 0) throw new Error("Failed to capture any screen");
  return capturedScreens;
}

function getNativeImagePixels(image) {
  const png = image.toPNG();
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const bitmap = image.toBitmap();
  if (width > 0 && height > 0 && bitmap.length === width * height * 4) {
    return { bitmap, width, height };
  }
  throw new Error("Could not read screen pixels at the display's native size");
}

function resizeImageToLongEdge(image, maximumLongEdge) {
  const size = image.getSize();
  const longEdge = Math.max(size.width, size.height);
  if (longEdge <= maximumLongEdge) return image;
  const ratio = maximumLongEdge / longEdge;
  return image.resize({
    width: Math.max(1, Math.round(size.width * ratio)),
    height: Math.max(1, Math.round(size.height * ratio)),
    quality: "best",
  });
}

async function captureDisplayPixels(display) {
  const physicalDisplayWidth = Math.max(1, Math.round(display.bounds.width * display.scaleFactor));
  const physicalDisplayHeight = Math.max(1, Math.round(display.bounds.height * display.scaleFactor));
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: { width: physicalDisplayWidth, height: physicalDisplayHeight },
  });
  const source = sources.find((item) => item.display_id === String(display.id));
  if (!source || source.thumbnail.isEmpty()) throw new Error("The selected display could not be captured");
  const pixels = getNativeImagePixels(source.thumbnail);
  return {
    image: nativeImage.createFromBitmap(pixels.bitmap, { width: pixels.width, height: pixels.height }),
    width: pixels.width,
    height: pixels.height,
    pixelPerDipX: pixels.width / display.bounds.width,
    pixelPerDipY: pixels.height / display.bounds.height,
  };
}

function getPhysicalCropRect(rect, sourceWidth, sourceHeight, pixelPerDipX, pixelPerDipY) {
  const pixelRect = {
    x: Math.max(0, Math.min(sourceWidth, Math.floor(rect.x * pixelPerDipX))),
    y: Math.max(0, Math.min(sourceHeight, Math.floor(rect.y * pixelPerDipY))),
    width: 0,
    height: 0,
  };
  pixelRect.width = Math.max(0, Math.min(sourceWidth - pixelRect.x, Math.ceil((rect.x + rect.width) * pixelPerDipX) - pixelRect.x));
  pixelRect.height = Math.max(0, Math.min(sourceHeight - pixelRect.y, Math.ceil((rect.y + rect.height) * pixelPerDipY) - pixelRect.y));
  return pixelRect;
}

function imageForCrop(image, display, pixelRect, sourceWidth, sourceHeight, pixelPerDipX, pixelPerDipY, label) {
  const cropped = resizeImageToLongEdge(image.crop(pixelRect), 1568);
  let imageBytes = cropped.toPNG();
  let mediaType = "image/png";
  if (imageBytes.length > 5 * 1024 * 1024) {
    imageBytes = cropped.toJPEG(90);
    mediaType = "image/jpeg";
  }
  const size = cropped.getSize();
  return {
    base64Image: imageBytes.toString("base64"),
    mediaType,
    label,
    displayBounds: display.bounds,
    screenshotWidthInPixels: size.width,
    screenshotHeightInPixels: size.height,
    pointMapping: {
      imageWidth: size.width,
      imageHeight: size.height,
      sourceWidth: pixelRect.width,
      sourceHeight: pixelRect.height,
      originX: pixelRect.x,
      originY: pixelRect.y,
      pixelPerDipX,
      pixelPerDipY,
    },
  };
}

function getAnnotationBounds(marks, pixelPerDipX, pixelPerDipY, displayBounds) {
  const points = [];
  for (const mark of marks) {
    if (Array.isArray(mark.points)) points.push(...mark.points);
    if (mark.start) points.push(mark.start);
    if (mark.end) points.push(mark.end);
  }
  if (!points.length) return null;
  const paddingX = 40 / pixelPerDipX;
  const paddingY = 40 / pixelPerDipY;
  const left = Math.min(...points.map((point) => point.x)) - paddingX;
  const top = Math.min(...points.map((point) => point.y)) - paddingY;
  const right = Math.max(...points.map((point) => point.x)) + paddingX;
  const bottom = Math.max(...points.map((point) => point.y)) + paddingY;
  const x = Math.max(0, left);
  const y = Math.max(0, top);
  return {
    x,
    y,
    width: Math.max(0, Math.min(displayBounds.width, right) - x),
    height: Math.max(0, Math.min(displayBounds.height, bottom) - y),
  };
}

function composeAnnotations(selectionWindow, capture, display, marks) {
  const composeId = ++nextAnnotationComposeId;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      ipcMain.removeListener("annotations-composed", onComposed);
      reject(new Error("Timed out while composing screen annotations"));
    }, 20000);
    const onComposed = (event, result = {}) => {
      if (event.sender !== selectionWindow.webContents || result.composeId !== composeId) return;
      clearTimeout(timeout);
      ipcMain.removeListener("annotations-composed", onComposed);
      try {
        resolve(nativeImage.createFromBuffer(Buffer.from(result.imageBase64, "base64")));
      } catch (error) {
        reject(error);
      }
    };
    ipcMain.on("annotations-composed", onComposed);
    selectionWindow.webContents.send("compose-annotations", {
      composeId,
      imageBase64: capture.image.toPNG().toString("base64"),
      imageWidth: capture.width,
      imageHeight: capture.height,
      pixelPerDipX: capture.pixelPerDipX,
      pixelPerDipY: capture.pixelPerDipY,
      annotations: marks,
    });
  });
}

async function captureSelectedArea(display, rect, marks = [], selectionWindow = null) {
  const capture = await captureDisplayPixels(display);
  const { image, width: sourceWidth, height: sourceHeight, pixelPerDipX, pixelPerDipY } = capture;
  if (marks.length && selectionWindow) {
    const annotatedImage = await composeAnnotations(selectionWindow, capture, display, marks);
    const cropRect = rect || getAnnotationBounds(marks, pixelPerDipX, pixelPerDipY, display.bounds);
    if (!cropRect) return null;
    const pixelRect = getPhysicalCropRect(cropRect, sourceWidth, sourceHeight, pixelPerDipX, pixelPerDipY);
    if (pixelRect.width < 24 || pixelRect.height < 24) return null;
    return [
      imageForCrop(image, display, pixelRect, sourceWidth, sourceHeight, pixelPerDipX, pixelPerDipY,
        "Image 1: clean crop of the area the user selected."),
      imageForCrop(annotatedImage, display, pixelRect, sourceWidth, sourceHeight, pixelPerDipX, pixelPerDipY,
        "Image 2: the same crop with the user's own colored marks. The marks point to what the user means by this, here, or what's wrong with this."),
    ];
  }

  if (!rect) return null;
  const pixelRect = getPhysicalCropRect(rect, sourceWidth, sourceHeight, pixelPerDipX, pixelPerDipY);
  if (pixelRect.width < 24 || pixelRect.height < 24) return null;

  // Work from raw pixels so crop coordinates stay physical across mixed-DPI displays.
  const cropImage = resizeImageToLongEdge(
    image.crop(pixelRect),
    1568
  );
  let cropBytes = cropImage.toPNG();
  let cropMediaType = "image/png";
  if (cropBytes.length > 5 * 1024 * 1024) {
    cropBytes = cropImage.toJPEG(90);
    cropMediaType = "image/jpeg";
  }
  const cropSize = cropImage.getSize();

  const contextImage = resizeImageToLongEdge(image, 1280);
  const contextBytes = contextImage.toJPEG(80);
  const contextSize = contextImage.getSize();
  const contextSelectionRect = {
    x: Math.round(pixelRect.x * contextSize.width / sourceWidth),
    y: Math.round(pixelRect.y * contextSize.height / sourceHeight),
    width: Math.round(pixelRect.width * contextSize.width / sourceWidth),
    height: Math.round(pixelRect.height * contextSize.height / sourceHeight),
  };

  return [
    {
      base64Image: cropBytes.toString("base64"),
      mediaType: cropMediaType,
      label: "Image 1: the area the user selected.",
      displayBounds: display.bounds,
      screenshotWidthInPixels: cropSize.width,
      screenshotHeightInPixels: cropSize.height,
      pointMapping: {
        imageWidth: cropSize.width,
        imageHeight: cropSize.height,
        sourceWidth: pixelRect.width,
        sourceHeight: pixelRect.height,
        originX: pixelRect.x,
        originY: pixelRect.y,
        pixelPerDipX,
        pixelPerDipY,
      },
    },
    {
      base64Image: contextBytes.toString("base64"),
      mediaType: "image/jpeg",
      label: `Image 2: full screen for context, selected area was at ${contextSelectionRect.x},${contextSelectionRect.y},${contextSelectionRect.width},${contextSelectionRect.height}.`,
      displayBounds: display.bounds,
      screenshotWidthInPixels: contextSize.width,
      screenshotHeightInPixels: contextSize.height,
      pointMapping: {
        imageWidth: contextSize.width,
        imageHeight: contextSize.height,
        sourceWidth,
        sourceHeight,
        originX: 0,
        originY: 0,
        pixelPerDipX,
        pixelPerDipY,
      },
    },
  ];
}

function handleAreaSelectionComplete(selection, sender) {
  if (!areaSelectionActive || selection.selectionId !== String(areaSelectionSessionId)) return;
  const display = screen.getAllDisplays().find((item) => String(item.id) === selection.displayId);
  const requestedRect = selection.rect;
  const hasRect = requestedRect && [requestedRect.x, requestedRect.y, requestedRect.width, requestedRect.height].every(Number.isFinite);
  const marks = Array.isArray(selection.marks) ? selection.marks : [];
  if (!display || (!hasRect && !marks.length)) {
    cancelAreaSelection();
    return;
  }

  let rect = null;
  if (hasRect && requestedRect.width > 0 && requestedRect.height > 0) {
    rect = {
      x: Math.max(0, Math.min(display.bounds.width, requestedRect.x)),
      y: Math.max(0, Math.min(display.bounds.height, requestedRect.y)),
      width: 0,
      height: 0,
    };
    rect.width = Math.max(0, Math.min(display.bounds.width - rect.x, requestedRect.x + requestedRect.width - rect.x));
    rect.height = Math.max(0, Math.min(display.bounds.height - rect.y, requestedRect.y + requestedRect.height - rect.y));
    if (rect.width * display.scaleFactor < 24 || rect.height * display.scaleFactor < 24) {
      cancelAreaSelection();
      return;
    }
  }
  const selectionWindow = BrowserWindow.fromWebContents(sender);
  if (!selectionWindow || !areaSelectionWindows.includes(selectionWindow)) {
    cancelAreaSelection();
    return;
  }

  areaSelectionActive = false;
  areaSelectionSessionId = 0;
  activeAreaSelectionDisplayId = null;
  for (const window of areaSelectionWindows) {
    if (window === selectionWindow && marks.length) window.hide();
    else if (!window.isDestroyed()) window.destroy();
  }
  areaSelectionWindows = marks.length ? [selectionWindow] : [];
  updateEscapeShortcut();
  globalShortcut.unregister("Return");
  globalShortcut.unregister("Control+Z");
  const capturePromise = captureSelectedArea(display, rect, marks, marks.length ? selectionWindow : null)
    .then((images) => {
      if (!images || isAppQuitting) return;
      pendingSelectedArea = { images, annotatedArea: marks.length > 0 };
      showSelectedAreaChip();
    })
    .catch((error) => {
      console.warn("⚠️ Could not capture selected area:", error.message);
    })
    .finally(() => {
      if (selectedAreaCapturePromise === capturePromise) selectedAreaCapturePromise = null;
      if (!isAppQuitting) {
        closeAreaSelectionWindows();
        restoreOverlaysAfterAreaSelection();
        refreshTrayMenu();
      }
    });
  selectedAreaCapturePromise = capturePromise;
  refreshTrayMenu();
}

// MARK: - Speech Output

let windowsSpeechProcess = null;

function stopAllSpeech() {
  isTextToSpeechPlaying = false;
  sendToAudioEngine("tts-stop");
  if (windowsSpeechProcess) {
    windowsSpeechProcess.kill();
    windowsSpeechProcess = null;
  }
}

/**
 * Speaks text with the built-in Windows voice (System.Speech). Used when
 * Sarvam text-to-speech isn't configured or fails. The text is passed through an
 * environment variable so nothing in it is ever parsed as PowerShell.
 */
function speakWithWindowsVoice(text, captionText = text) {
  return new Promise((resolve) => {
    isTextToSpeechPlaying = true;
    const speechTurn = activeTurn;
    startCaptionSpeech(captionText, Math.max(1200, String(captionText || "").length * 70));
    windowsSpeechProcess = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Add-Type -AssemblyName System.Speech; $speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer; $speaker.Speak($env:SARAS_SPEECH_TEXT)",
      ],
      { env: { ...process.env, SARAS_SPEECH_TEXT: text }, windowsHide: true }
    );
    const speechProcess = windowsSpeechProcess;
    const finishSpeech = () => {
      if (windowsSpeechProcess === speechProcess) {
        windowsSpeechProcess = null;
        isTextToSpeechPlaying = false;
        finishCaptionSpeech();
        if (speechTurn && activeTurn === speechTurn) {
          setVoiceState("idle");
          scheduleTransientHideIfNeeded();
        }
      }
    };
    speechProcess.once("exit", () => {
      finishSpeech();
      resolve();
    });
    speechProcess.once("error", () => {
      finishSpeech();
      resolve();
    });
  });
}

// A sentence ends at . ! ? or the Devanagari danda followed by whitespace, or at a newline.
const sentenceBoundaryPattern = /[.!?।]+["')\]]*\s+|\n+/g;
// After the first sentence, batch text into requests of at least this size so
// there are fewer round trips while earlier audio is already playing.
const minimumLaterSpeechChunkCharacters = 140;
const pointTagAtEndPattern = /\[POINT:[^\]]*\]\s*$/;

/**
 * Speaks a Claude reply while it is still streaming. Each finished sentence
 * (or batch of sentences) goes to Sarvam right away; requests run in
 * parallel but play strictly in order. The first audio usually starts a
 * couple of seconds after Claude's first sentence, instead of after the
 * whole reply plus one long TTS request.
 *
 * push(fullTextSoFar) is called on every text delta; finish(fullText) once
 * the stream ends. Anything from a "[" onward is held back until finish so a
 * trailing [POINT:...] tag is never read aloud.
 */
function createStreamingSpeaker(responseAbortSignal, turnId) {
  let consumedLength = 0;
  let spokenText = "";
  let languageCode = null;
  let hasStartedPlayback = false;
  let speechError = null;
  let queuedChunkCount = 0;
  let playbackChain = Promise.resolve();

  function queueChunk(rawChunk) {
    const textChunk = rawChunk.trim();
    if (!textChunk) return;
    // Once any Tamil appears, stay on the Tamil voice for the rest of the reply.
    if (tamilScriptPattern.test(textChunk)) languageCode = "ta-IN";
    const chunkLanguageCode = languageCode || "en-IN";
    const captionStart = spokenText ? spokenText.length + 1 : 0;
    spokenText = spokenText ? `${spokenText} ${textChunk}` : textChunk;
    const captionEnd = spokenText.length;
    queuedChunkCount += 1;

    // Start the request now; play it only after every earlier chunk.
    const audioPromise = fetchSarvamSpeechAudio(textChunk, chunkLanguageCode, responseAbortSignal);
    audioPromise.catch(() => {});
    playbackChain = playbackChain.then(async () => {
      if (speechError || responseAbortSignal.aborted) return;
      let audioChunks;
      try {
        audioChunks = await audioPromise;
      } catch (error) {
        speechError = error;
        return;
      }
      if (responseAbortSignal.aborted) return;
      if (!hasStartedPlayback) startCaptionSpeech(spokenText);
      else extendCaptionText(spokenText);
      for (let audioIndex = 0; audioIndex < audioChunks.length; audioIndex += 1) {
        const pieceStart = captionStart + Math.floor(((captionEnd - captionStart) * audioIndex) / audioChunks.length);
        const pieceEnd = captionStart + Math.floor(((captionEnd - captionStart) * (audioIndex + 1)) / audioChunks.length);
        isTextToSpeechPlaying = true;
        sendToAudioEngine(hasStartedPlayback ? "tts-enqueue" : "tts-play", {
          audioBytes: audioChunks[audioIndex], mimeType: "audio/mpeg",
          captionStart: pieceStart, captionEnd: pieceEnd, turnId,
        });
        hasStartedPlayback = true;
      }
    });
  }

  function queueText(text) {
    for (const piece of splitTextForTextToSpeech(text)) queueChunk(piece);
  }

  return {
    push(fullTextSoFar) {
      if (responseAbortSignal.aborted || speechError) return;
      const bracketIndex = fullTextSoFar.indexOf("[");
      const speakableText = bracketIndex === -1 ? fullTextSoFar : fullTextSoFar.slice(0, bracketIndex);
      const pendingText = speakableText.slice(consumedLength);
      let lastBoundaryEnd = 0;
      for (const match of pendingText.matchAll(sentenceBoundaryPattern)) lastBoundaryEnd = match.index + match[0].length;
      if (lastBoundaryEnd === 0) return;
      if (queuedChunkCount > 0 && lastBoundaryEnd < minimumLaterSpeechChunkCharacters) return;
      queueText(pendingText.slice(0, lastBoundaryEnd));
      consumedLength += lastBoundaryEnd;
    },

    /** Speaks whatever is left, waits for every request, then closes the queue. */
    async finish(fullText) {
      if (!responseAbortSignal.aborted && !speechError) {
        const finalSpeakableText = fullText.replace(pointTagAtEndPattern, "");
        queueText(finalSpeakableText.slice(consumedLength));
        consumedLength = finalSpeakableText.length;
      }
      await playbackChain;
      if (responseAbortSignal.aborted) return;
      if (speechError) console.warn("⚠️ Sarvam text-to-speech error:", speechError.message);
      if (hasStartedPlayback) {
        sendToAudioEngine("tts-input-complete", { turnId });
      } else if (speechError && spokenText) {
        setVoiceState("responding");
        await speakWithWindowsVoice(spokenText, spokenText);
      }
    },

    /** Drops anything not yet played (used when the reply turns out to be a refusal). */
    discard() {
      speechError = speechError || new Error("discarded");
    },
  };
}

// MARK: - Push To Talk

function handlePushToTalkPressed() {
  pushToTalkSessionCounter += 1;
  const sessionId = pushToTalkSessionCounter;

  if (areaSelectionActive) cancelAreaSelection();
  if (activeTurn) cancelCurrentReply();
  else {
    currentResponseAbortController?.abort();
    currentResponseAbortController = null;
  }
  stopAllSpeech();
  hideCaptionImmediately();
  activePointingAnimation = null;
  statusBubbleText = "";

  showOverlays();
  setVoiceState("listening");
  latestAudioLevel = 0;

  sendToAudioEngine("recording-start", { sessionId, liveTranscriptionURL: buildLiveTranscriptionURL() });
}

async function handlePushToTalkReleased() {
  if (voiceState !== "listening") return;
  const sessionId = pushToTalkSessionCounter;
  setVoiceState("processing");

  const finishedRecording = await new Promise((resolve) => {
    resolvePendingRecording = resolve;
    sendToAudioEngine("recording-finish", { sessionId });
    // Hard ceiling in case the audio window never answers (it may wait up
    // to 2.5 s for the live transcript).
    setTimeout(() => resolve(null), 8000);
  });
  resolvePendingRecording = null;
  if (sessionId !== pushToTalkSessionCounter || isAppQuitting) return;

  // Ignore accidental taps: nothing worth transcribing.
  if (!finishedRecording || finishedRecording.recordedSeconds < 0.4) {
    setVoiceState("idle");
    scheduleTransientHideIfNeeded();
    return;
  }

  let transcript = finishedRecording.liveTranscript || "";
  if (transcript) {
    console.log("⚡ Live transcript ready on release");
  } else try {
    if (configuration.useLiveTranscription) console.log("↩️ No live transcript; uploading the recording instead");
    transcript = await transcribeRecordingWithSarvam(finishedRecording.wavBytes);
  } catch (error) {
    console.warn("⚠️", error.message);
    if (sessionId !== pushToTalkSessionCounter) return;
    setVoiceState("idle");
    showStatusBubble(`couldn't transcribe that — is the worker running with a Sarvam key? (${error.message.slice(0, 100)})`);
    scheduleTransientHideIfNeeded();
    return;
  }

  if (sessionId !== pushToTalkSessionCounter) return;
  if (!transcript) {
    setVoiceState("idle");
    showStatusBubble("didn't catch that — try again", 3000);
    scheduleTransientHideIfNeeded();
    return;
  }
  console.log(`🎙️ Transcript: "${transcript}"`);
  sendTranscriptToClaudeWithScreenshot(transcript);
}

function handlePushToTalkCancelled() {
  sendToAudioEngine("recording-cancel", { sessionId: pushToTalkSessionCounter });
  setVoiceState("idle");
  scheduleTransientHideIfNeeded();
}

/**
 * Global Ctrl + Alt hold detection via a low-level keyboard hook (the Windows
 * equivalent of the Mac app's listen-only CGEvent tap). Pressing any other
 * key while holding the combo cancels the session, so ordinary shortcuts like
 * Ctrl+Alt+T don't trigger a question.
 */
function startGlobalPushToTalkHook() {
  let isControlHeld = false;
  let isAltHeld = false;
  let isShiftHeld = false;
  let isShortcutActive = false;

  const isControlKey = (keycode) => keycode === UiohookKey.Ctrl || keycode === UiohookKey.CtrlRight;
  const isAltKey = (keycode) => keycode === UiohookKey.Alt || keycode === UiohookKey.AltRight;
  const isShiftKey = (keycode) => keycode === UiohookKey.Shift || keycode === UiohookKey.ShiftRight;

  uIOhook.on("keydown", (event) => {
    if (isControlKey(event.keycode)) {
      isControlHeld = true;
    } else if (isAltKey(event.keycode)) {
      isAltHeld = true;
    } else if (isShiftKey(event.keycode)) {
      isShiftHeld = true;
      if (isShortcutActive) {
        isShortcutActive = false;
        handlePushToTalkCancelled();
      }
      return;
    } else {
      if (isShortcutActive) {
        isShortcutActive = false;
        handlePushToTalkCancelled();
      }
      return;
    }
    if (isControlHeld && isAltHeld && !isShiftHeld && !isShortcutActive) {
      isShortcutActive = true;
      handlePushToTalkPressed();
    }
  });

  uIOhook.on("keyup", (event) => {
    if (isControlKey(event.keycode)) isControlHeld = false;
    else if (isAltKey(event.keycode)) isAltHeld = false;
    else if (isShiftKey(event.keycode)) isShiftHeld = false;
    else return;

    if (isShortcutActive) {
      isShortcutActive = false;
      handlePushToTalkReleased();
    }
  });

  uIOhook.start();
}

// MARK: - AI Response Pipeline

async function sendTranscriptToClaudeWithScreenshot(transcript) {
  if (activeTurn) cancelCurrentReply();
  else currentResponseAbortController?.abort();
  stopAllSpeech();
  hideCaptionImmediately();
  const responseAbortController = new AbortController();
  currentResponseAbortController = responseAbortController;
  const turn = {
    id: ++nextTurnId,
    startedAt: Date.now(),
    userTranscript: transcript,
    cancelled: false,
    historyEntry: null,
  };
  activeTurn = turn;

  showOverlays();
  setVoiceState("processing");

  try {
    if (selectedAreaCapturePromise) await selectedAreaCapturePromise;
    if (responseAbortController.signal.aborted || !isCurrentTurn(turn)) return;
    const selectedArea = pendingSelectedArea;
    if (selectedArea) discardSelectedArea();
    const screenCaptures = selectedArea ? selectedArea.images : await captureAllScreensAsJPEG();
    if (responseAbortController.signal.aborted || !isCurrentTurn(turn)) return;

    const streamingSpeaker = createStreamingSpeaker(responseAbortController.signal, turn.id);
    const { responseText, stopReason } = await streamClaudeResponse({
      labeledImages: screenCaptures,
      userPrompt: transcript,
      abortSignal: responseAbortController.signal,
      selectedArea: Boolean(selectedArea),
      annotatedArea: Boolean(selectedArea?.annotatedArea),
      onTextDelta: (textSoFar) => streamingSpeaker.push(textSoFar),
    });
    if (responseAbortController.signal.aborted || !isCurrentTurn(turn)) return;

    if (stopReason === "refusal") {
      streamingSpeaker.discard();
      stopAllSpeech();
      setVoiceState("responding");
      await speakWithWindowsVoice("sorry, i can't help with that one.");
      return;
    }

    const parseResult = parsePointingCoordinates(responseText);
    const spokenText = parseResult.spokenText;

    // Pick the capture Claude referenced (screenN), else the cursor screen.
    const targetScreenCapture = selectedArea
      ? (parseResult.screenNumber && parseResult.screenNumber >= 1 && parseResult.screenNumber <= screenCaptures.length
        ? screenCaptures[parseResult.screenNumber - 1]
        : screenCaptures[0])
      : (parseResult.screenNumber && parseResult.screenNumber >= 1 && parseResult.screenNumber <= screenCaptures.length
        ? screenCaptures[parseResult.screenNumber - 1]
        : screenCaptures.find((capture) => capture.isCursorScreen));

    if (parseResult.coordinate && targetScreenCapture) {
      // Claude's coordinates are screenshot pixels (top-left origin). Scale to
      // the display's DIP bounds, then offset into global screen coordinates.
      const screenshotWidth = targetScreenCapture.screenshotWidthInPixels;
      const screenshotHeight = targetScreenCapture.screenshotHeightInPixels;
      const displayBounds = targetScreenCapture.displayBounds;
      const clampedX = Math.max(0, Math.min(parseResult.coordinate.x, screenshotWidth));
      const clampedY = Math.max(0, Math.min(parseResult.coordinate.y, screenshotHeight));
      const pointMapping = targetScreenCapture.pointMapping;
      const globalTargetPoint = pointMapping
        ? {
            x: displayBounds.x + (pointMapping.originX + clampedX * (pointMapping.sourceWidth / pointMapping.imageWidth)) / pointMapping.pixelPerDipX,
            y: displayBounds.y + (pointMapping.originY + clampedY * (pointMapping.sourceHeight / pointMapping.imageHeight)) / pointMapping.pixelPerDipY,
          }
        : {
            x: displayBounds.x + clampedX * (displayBounds.width / screenshotWidth),
            y: displayBounds.y + clampedY * (displayBounds.height / screenshotHeight),
          };
      startPointingAnimation(globalTargetPoint, parseResult.elementLabel);
      console.log(`🎯 Pointing at "${parseResult.elementLabel || "element"}"`, globalTargetPoint);
    }

    turn.historyEntry = { userTranscript: transcript, assistantResponse: spokenText };
    conversationHistory.push(turn.historyEntry);
    if (conversationHistory.length > 10) {
      conversationHistory = conversationHistory.slice(-10);
    }

    console.log(`🤖 Saras: ${spokenText}`);
    await streamingSpeaker.finish(responseText);
  } catch (error) {
    if (responseAbortController.signal.aborted || !isCurrentTurn(turn)) return;
    console.warn("⚠️ Companion response error:", error.message);
    showStatusBubble(`couldn't reach claude: ${error.message.slice(0, 140)}`);
    setVoiceState("responding");
    await speakWithWindowsVoice("something went wrong reaching claude. check that the worker is running.");
  } finally {
    if (isCurrentTurn(turn) && currentResponseAbortController === responseAbortController) {
      // If Sarvam audio is still playing, the audio window flips us to idle when it ends.
      if (!isTextToSpeechPlaying) setVoiceState("idle");
      scheduleTransientHideIfNeeded();
    }
  }
}

// MARK: - IPC From Renderers

function registerIPCHandlers() {
  ipcMain.on("audio-level", (_event, level) => {
    latestAudioLevel = level;
  });

  ipcMain.on("recording-complete", (_event, { sessionId, wavBytes, recordedSeconds, liveTranscript }) => {
    if (sessionId === pushToTalkSessionCounter && resolvePendingRecording) {
      resolvePendingRecording({ wavBytes, recordedSeconds, liveTranscript });
    }
  });

  ipcMain.on("recording-error", (_event, { sessionId, message }) => {
    console.warn("⚠️ Recording error:", message);
    if (sessionId === pushToTalkSessionCounter) {
      showStatusBubble(`recording error: ${String(message).slice(0, 120)}`);
    }
  });

  ipcMain.on("tts-started", (_event, { turnId } = {}) => {
    if (!activeTurn || activeTurn.id !== turnId || activeTurn.cancelled) return;
    console.log(`⏱️ First audio ${Date.now() - activeTurn.startedAt} ms after the question was sent`);
    isTextToSpeechPlaying = true;
    if (voiceState === "processing" || voiceState === "idle") setVoiceState("responding");
  });

  ipcMain.on("tts-ended", (_event, { turnId } = {}) => {
    if (!activeTurn || activeTurn.id !== turnId || activeTurn.cancelled) return;
    isTextToSpeechPlaying = false;
    finishCaptionSpeech();
    // "processing" covers playback that failed before it ever started.
    if (voiceState === "responding" || voiceState === "processing") setVoiceState("idle");
    scheduleTransientHideIfNeeded();
  });

  ipcMain.on("tts-caption-progress", (_event, { turnId, visibleCharacters } = {}) => {
    if (activeTurn?.id === turnId && !activeTurn.cancelled) updateCaptionProgress(visibleCharacters);
  });

  ipcMain.on("ask-typed-question", (_event, question) => {
    if (areaSelectionActive) cancelAreaSelection();
    askByTypingWindow?.hide();
    const trimmedQuestion = String(question || "").trim();
    if (!trimmedQuestion) return;
    // Give the ask window a moment to disappear before the screenshot.
    setTimeout(() => sendTranscriptToClaudeWithScreenshot(trimmedQuestion), 150);
  });

  ipcMain.on("ask-window-close", () => askByTypingWindow?.hide());

  ipcMain.on("selection-complete", (event, selection) => handleAreaSelectionComplete(selection || {}, event.sender));
  ipcMain.on("selection-active", (event, { displayId, selectionId } = {}) => {
    if (!areaSelectionActive || selectionId !== String(areaSelectionSessionId) ||
        !areaSelectionWindows.some((window) => !window.isDestroyed() && window.webContents === event.sender)) return;
    activeAreaSelectionDisplayId = displayId;
    for (const window of areaSelectionWindows) {
      if (!window.isDestroyed()) window.webContents.send("selection-set-active", { displayId, selectionId });
    }
  });
  ipcMain.on("selection-cancel", (_event, { selectionId } = {}) => {
    if (areaSelectionActive && selectionId === String(areaSelectionSessionId)) cancelAreaSelection();
  });
  ipcMain.on("discard-selected-area", discardSelectedArea);
}

// MARK: - Windows: audio engine + ask-by-typing

function createAudioEngineWindow() {
  audioEngineWindow = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  audioEngineWindow.loadFile(path.join(__dirname, "audio.html"));
}

function openAskByTypingWindow() {
  if (!askByTypingWindow || askByTypingWindow.isDestroyed()) {
    askByTypingWindow = new BrowserWindow({
      width: 520,
      height: 92,
      frame: false,
      transparent: true,
      resizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    askByTypingWindow.setContentProtection(true);
    askByTypingWindow.loadFile(path.join(__dirname, "ask.html"));
    askByTypingWindow.on("blur", () => askByTypingWindow?.hide());
  }
  const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const workArea = cursorDisplay.workArea;
  askByTypingWindow.setPosition(
    Math.round(workArea.x + (workArea.width - 520) / 2),
    Math.round(workArea.y + workArea.height * 0.3)
  );
  askByTypingWindow.show();
  askByTypingWindow.focus();
  askByTypingWindow.webContents.send("ask-window-opened");
}

// MARK: - Tray

/** 16x16 blue triangle drawn into a raw BGRA bitmap (no icon file needed). */
function createTrayIconImage() {
  const iconSize = 16;
  const bitmap = Buffer.alloc(iconSize * iconSize * 4);
  for (let y = 0; y < iconSize; y++) {
    for (let x = 0; x < iconSize; x++) {
      // Cursor-style triangle: left edge, top edge, and a diagonal hypotenuse.
      const isInsideTriangle = x >= 1 && y >= 1 && x + y <= 15 && x <= 14 && y <= 14;
      const offset = (y * iconSize + x) * 4;
      if (isInsideTriangle) {
        bitmap[offset] = 0xf6; // B
        bitmap[offset + 1] = 0x82; // G
        bitmap[offset + 2] = 0x3b; // R
        bitmap[offset + 3] = 0xff; // A
      }
    }
  }
  return nativeImage.createFromBitmap(bitmap, { width: iconSize, height: iconSize });
}

const voiceStateLabels = {
  idle: "ready — hold Ctrl + Alt and talk",
  listening: "listening…",
  processing: "thinking…",
  responding: "talking…",
};

function refreshTrayMenu() {
  if (!tray) return;
  tray.setToolTip(`Saras — ${voiceStateLabels[voiceState]}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Saras: ${voiceStateLabels[voiceState]}`, enabled: false },
      { type: "separator" },
      { label: "Ask by typing…", click: openAskByTypingWindow },
      {
        label: "Ask about an area…",
        enabled: !areaSelectionActive && !selectedAreaCapturePromise,
        click: beginAreaSelection,
      },
      {
        label: "Show Saras all the time",
        type: "checkbox",
        checked: configuration.showSarasAlways,
        click: (menuItem) => {
          configuration.showSarasAlways = menuItem.checked;
          saveConfiguration();
          if (configuration.showSarasAlways) showOverlays();
          else if (voiceState === "idle") hideOverlays();
        },
      },
      {
        label: "Show captions",
        type: "checkbox",
        checked: captionSettings.showCaptions,
        click: (menuItem) => {
          captionSettings.showCaptions = menuItem.checked;
          saveCaptionSettings();
          if (menuItem.checked) createCaptionWindow();
          else {
            hideCaptionImmediately();
            captionWindow?.destroy();
            captionWindow = null;
          }
          refreshTrayMenu();
        },
      },
      {
        label: "Model",
        submenu: availableModels.map((availableModel) => ({
          label: availableModel.label,
          type: "radio",
          checked: configuration.model === availableModel.id,
          click: () => {
            configuration.model = availableModel.id;
            saveConfiguration();
            refreshTrayMenu();
          },
        })),
      },
      {
        label: "Clear conversation",
        click: () => {
          conversationHistory = [];
          hideCaptionImmediately();
        },
      },
      { type: "separator" },
      { label: `Worker: ${configuration.workerBaseURL}`, enabled: false },
      { label: "Quit Saras", click: () => app.quit() },
    ])
  );
}

async function checkWorkerReachable() {
  try {
    // The Worker answers GET with 405; any HTTP answer means it's up.
    await fetch(configuration.workerBaseURL, { method: "GET", signal: AbortSignal.timeout(4000) });
  } catch {
    showOverlays();
    showStatusBubble(`can't reach the worker at ${configuration.workerBaseURL} — start it with "npm run worker"`, 10000);
    scheduleTransientHideIfNeeded();
  }
}

// MARK: - App Lifecycle

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setName("Saras");
  app.setAppUserModelId("com.saras.desktop");
  app.whenReady().then(() => {
    // Allow the hidden audio window to use the microphone.
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      callback(permission === "media");
    });
    session.defaultSession.setPermissionCheckHandler((_webContents, permission) => permission === "media");

    registerIPCHandlers();
    registerAreaSelectionHotkey();
    createAudioEngineWindow();
    createOverlayWindows();
    createCaptionWindow();

    tray = new Tray(createTrayIconImage());
    tray.on("click", () => tray.popUpContextMenu());
    refreshTrayMenu();

    if (configuration.showSarasAlways) showOverlays();

    screen.on("display-added", refreshDisplayWindows);
    screen.on("display-removed", refreshDisplayWindows);
    screen.on("display-metrics-changed", refreshDisplayWindows);

    buddyAnimationInterval = setInterval(stepBuddyAnimation, 16);
    startGlobalPushToTalkHook();
    checkWorkerReachable();

    console.log(`✨ Saras running. Worker: ${configuration.workerBaseURL}, model: ${configuration.model}`);
    console.log("   Hold Ctrl + Alt and talk. Right-click the tray icon for options.");
  });

  // Tray app: keep running with no visible windows.
  app.on("window-all-closed", () => {});

  // Shut down in order while every window still exists: stop the work that
  // talks to windows first (animation loop, hotkey hook, requests, speech),
  // then let Electron close the windows. This avoids "Object has been
  // destroyed" errors from messages sent to windows that are already gone.
  app.on("before-quit", () => {
    if (isAppQuitting) return;
    isAppQuitting = true;
    globalShortcut.unregister("Escape");
    globalShortcut.unregister("Control+Alt+Shift+S");
    globalShortcut.unregister("Return");
    globalShortcut.unregister("Control+Z");

    clearInterval(buddyAnimationInterval);
    clearTimeout(transientHideTimer);
    clearTimeout(statusBubbleClearTimer);
    clearTimeout(captionHideTimer);
    clearInterval(captionSpeechTimer);
    screen.removeListener("display-added", refreshDisplayWindows);
    screen.removeListener("display-removed", refreshDisplayWindows);
    screen.removeListener("display-metrics-changed", refreshDisplayWindows);
    clearTimeout(captionSaveTimer);
    if (captionWindow && !captionWindow.isDestroyed()) captionSettings.bounds = captionWindow.getBounds();
    persistCaptionSettingsNow();
    closeAreaSelectionWindows();
    if (selectedAreaChipWindow && !selectedAreaChipWindow.isDestroyed()) selectedAreaChipWindow.destroy();
    selectedAreaChipWindow = null;

    try {
      uIOhook.removeAllListeners();
      uIOhook.stop();
    } catch {}

    currentResponseAbortController?.abort();
    currentResponseAbortController = null;
    resolvePendingRecording?.(null);
    stopAllSpeech();

    tray?.destroy();
    tray = null;
  });
}
