//
//  main.js — Saras (Electron main process)
//
//  Saras desktop companion for Windows. Owns the tray icon, the
//  transparent cursor overlays (one per display), the global push-to-talk
//  hook (hold Ctrl + Alt), screen capture, the Claude request, and the
//  pipeline that ties them together:
//
//    hold Ctrl+Alt → record mic → release → Sarvam speech-to-text (Hindi +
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
// Prefer the discrete GPU for board rendering on hybrid laptops.
app.commandLine.appendSwitch("force_high_performance_gpu");

const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const { uIOhook, UiohookKey } = require("uiohook-napi");
const { buildSystemPrompt } = require("./systemPrompt");
const { parsePointingCoordinates } = require("./pointParsing");
const { parseReply, compactReplyForHistory } = require("./visuals/replyParser");
const {
  registerCardSchemePrivileges,
  registerCardProtocol,
  createBoardController,
} = require("./visuals/boardWindow");
const { boardDemoReply, planeDemoReply } = require("./visuals/demoReply");

// The sandboxed scheme for visual cards must be registered before "ready".
registerCardSchemePrivileges();

// MARK: - Configuration

const defaultConfiguration = {
  // Local `wrangler dev` by default. Point this at your deployed
  // https://<name>.<subdomain>.workers.dev URL once the Worker is deployed.
  workerBaseURL: "http://127.0.0.1:8787",
  model: "claude-sonnet-5-5",
  // Low effort keeps voice replies snappy.
  effort: "low",
  // Extended thinking adds seconds before the first word; off for voice.
  useThinking: false,
  showSarasAlways: true,
  // Let Claude write three.js 3D cards on the board. Off by default: 3D cards
  // take long to write and push back the first spoken word.
  useVisual3D: false,
  // Sarvam speech-to-text: saaras:v4 in codemix mode keeps Hindi words in
  // Devanagari and English words in English ("unknown" = auto-detect).
  speechToTextModel: "saaras:v4",
  speechToTextMode: "codemix",
  speechToTextLanguageCode: "hi-IN",
  // Stream the mic to Sarvam real-time speech-to-text while the keys are held,
  // so the transcript is ready right after release. The WAV upload stays as
  // the fallback.
  useLiveTranscription: true,
  // Sarvam text-to-speech (bulbul). Devanagari uses hi-IN, Tamil script uses ta-IN,
  // English-only replies use en-IN.
  textToSpeechModel: "bulbul:v3",
  textToSpeechSpeaker: "shubh",
  textToSpeechPace: 1.05,
  // Explanations with a board or a model are spoken a little slower, with a
  // short pause before each new step so the student can read the last one.
  textToSpeechExplainPace: 0.9,
  boardStepPauseMs: 700,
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
let captionSettings = { showCaptions: true, bounds: null, expanded: false, expandedBounds: null };
/** What the chat window shows: { question, answer, stopped } per turn (display only). */
let chatLog = [];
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
/** Latest maths step, shown rendered above the caption text. */
let activeCaptionFormula = "";
/** The visual board window; created once the app is ready. */
let board = null;
/** Marks Claude drew on the real screen: { kind, points, radius, label, shownAt }. */
let activeScreenMarks = [];
const screenMarkLifetimeMs = 9000;
/** Strokes the user drew while holding Ctrl + Alt, in global screen DIPs. */
let inkStrokes = [];
let isInkModeOn = false;
let inkClearTimer = null;
let nextInkComposeId = 0;
let inkHintShownCount = 0;
captionSettings = loadCaptionSettings();

let tray = null;
let audioEngineWindow = null;
let askByTypingWindow = null;
/** @type {{ window: BrowserWindow, displayBounds: Electron.Rectangle }[]} */
let overlayWindows = [];

// Resolves with the finished push-to-talk recording ({ wavBytes, recordedSeconds }) or null.
let resolvePendingRecording = null;
let pushToTalkSessionCounter = 0;
let pushToTalkPressedAt = 0;
let keyReleaseWatcher = null;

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
      expanded: saved.expanded === true,
      expandedBounds: saved.expandedBounds && typeof saved.expandedBounds === "object" ? saved.expandedBounds : null,
    };
  } catch {
    return { showCaptions: true, bounds: null, expanded: false, expandedBounds: null };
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

// The caption window is either a see-through caption (compact) or an opaque
// conversation window you can type into (expanded). Each mode keeps its own
// size and position.
const captionModeLimits = {
  compact: { minWidth: 240, minHeight: 80, maxWidth: 760, maxHeight: 520, width: 360, height: 150 },
  expanded: { minWidth: 340, minHeight: 360, maxWidth: 960, maxHeight: 1200, width: 420, height: 580 },
};

function captionBoundsFor(expanded) {
  const limits = captionModeLimits[expanded ? "expanded" : "compact"];
  const saved = expanded ? captionSettings.expandedBounds : captionSettings.bounds;
  const display = saved && screen.getAllDisplays().find(({ workArea }) =>
    saved.x >= workArea.x && saved.y >= workArea.y &&
    saved.x + saved.width <= workArea.x + workArea.width &&
    saved.y + saved.height <= workArea.y + workArea.height
  );
  const workArea = (display || screen.getDisplayNearestPoint(screen.getCursorScreenPoint())).workArea;
  const width = Math.max(limits.minWidth, Math.min(limits.maxWidth, saved?.width || limits.width, workArea.width));
  const height = Math.max(limits.minHeight, Math.min(limits.maxHeight, saved?.height || limits.height, workArea.height));
  return display
    ? { x: saved.x, y: saved.y, width, height }
    : { x: workArea.x + workArea.width - width - 28, y: workArea.y + workArea.height - height - 40, width, height };
}

function applyCaptionModeLimits(expanded) {
  const limits = captionModeLimits[expanded ? "expanded" : "compact"];
  captionWindow.setMinimumSize(limits.minWidth, limits.minHeight);
  captionWindow.setMaximumSize(limits.maxWidth, limits.maxHeight);
}

let isApplyingCaptionMode = false;

function rememberCaptionBounds() {
  if (isApplyingCaptionMode || !captionWindow || captionWindow.isDestroyed()) return;
  if (captionSettings.expanded) captionSettings.expandedBounds = captionWindow.getBounds();
  else captionSettings.bounds = captionWindow.getBounds();
  saveCaptionSettings();
}

function createCaptionWindow() {
  if (!captionSettings.showCaptions || isAppQuitting || (captionWindow && !captionWindow.isDestroyed())) return;
  captionWindow = new BrowserWindow({
    ...captionBoundsFor(captionSettings.expanded),
    frame: false,
    transparent: true,
    resizable: true,
    movable: true,
    // Only the expanded window takes keyboard focus (for typing).
    focusable: captionSettings.expanded,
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
  applyCaptionModeLimits(captionSettings.expanded);
  captionWindow.setAlwaysOnTop(true, "screen-saver");
  captionWindow.setContentProtection(true);
  captionWindow.loadFile(path.join(__dirname, "caption.html"));
  captionWindow.on("move", rememberCaptionBounds);
  captionWindow.on("resize", rememberCaptionBounds);
  captionWindow.on("closed", () => { captionWindow = null; });
  captionWindow.webContents.on("did-finish-load", () => {
    sendToCaptionWindow("caption-mode", { expanded: captionSettings.expanded });
    sendToCaptionWindow("chat-status", { state: voiceState });
    sendChatHistory();
  });
  captionWindow.once("ready-to-show", () => {
    if (!captionWindow || captionWindow.isDestroyed()) return;
    if (captionSettings.expanded) {
      captionWindow.show();
      captionWindow.focus();
    } else if (activeCaptionText && captionSettings.showCaptions) {
      captionWindow.showInactive();
    }
    if (activeCaptionText) {
      sendToCaptionWindow("caption-show", { text: activeCaptionText, visibleCharacters: activeCaptionVisibleCharacters });
      if (activeCaptionFormula) sendToCaptionWindow("caption-formula", { latex: activeCaptionFormula });
    }
  });
}

/** Switches between the see-through caption and the conversation window. */
function setCaptionExpanded(expanded) {
  if (!captionSettings.showCaptions) captionSettings.showCaptions = true;
  captionSettings.expanded = expanded;
  saveCaptionSettings();
  refreshTrayMenu();
  if (!captionWindow || captionWindow.isDestroyed()) {
    createCaptionWindow();
    return;
  }
  isApplyingCaptionMode = true;
  captionWindow.setFocusable(expanded);
  applyCaptionModeLimits(expanded);
  captionWindow.setBounds(captionBoundsFor(expanded));
  isApplyingCaptionMode = false;
  sendToCaptionWindow("caption-mode", { expanded });
  if (expanded) {
    sendToCaptionWindow("chat-status", { state: voiceState });
    sendChatHistory();
    captionWindow.show();
    captionWindow.focus();
  } else if (!activeCaptionText) {
    captionWindow.hide();
  }
}

function sendChatHistory() {
  sendToCaptionWindow("chat-history", {
    // The turn that just finished speaking may not have filed its final text
    // yet; show the caption text until it does.
    // While Saras is still answering, that turn is drawn live, not from here.
    entries: chatLog.filter((entry) => !(entry === activeTurn?.chatEntry &&
      (voiceState === "processing" || voiceState === "responding"))).map((entry) => ({
      question: entry.question,
      answer: entry.answer || (entry === activeTurn?.chatEntry ? activeCaptionText : ""),
      stopped: entry.stopped,
    })),
  });
}

/** Shows a maths step, rendered, above the spoken words in the caption. */
function showCaptionFormula(latex) {
  if (!activeCaptionText || !captionSettings.showCaptions) return;
  activeCaptionFormula = latex;
  sendToCaptionWindow("caption-formula", { latex });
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
  board?.keepOnScreen();
}

function hideCaptionImmediately() {
  clearTimeout(captionHideTimer);
  clearInterval(captionSpeechTimer);
  activeCaptionText = "";
  activeCaptionFormula = "";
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

// MARK: - Drawing On The Screen
//
// When drawing is enabled for a question, the overlays take the mouse so the user can circle
// or underline what they mean. The strokes stay visible during the answer and
// are drawn onto the screenshot Claude gets.

function sendToOverlays(channel, payload) {
  for (const { window } of overlayWindows) {
    if (!isAppQuitting && !window.isDestroyed()) window.webContents.send(channel, payload);
  }
}

function setInkMode(enabled) {
  isInkModeOn = enabled;
  for (const overlay of overlayWindows) updateOverlayMouseInput(overlay, enabled);
  sendToOverlays("ink-mode", { enabled });
}

function updateOverlayMouseInput(overlay, acceptsMouse) {
  if (overlay.window.isDestroyed() || overlay.acceptsMouse === acceptsMouse) return;
  overlay.window.setIgnoreMouseEvents(!acceptsMouse);
  overlay.acceptsMouse = acceptsMouse;
}

function clearInk() {
  clearTimeout(inkClearTimer);
  inkStrokes = [];
  sendToOverlays("ink-clear");
}

/** Draws the user's strokes onto one screenshot (in an overlay renderer); resolves to base64 JPEG or null. */
function composeInkOntoCapture(capture, strokes) {
  const overlay = overlayWindows.find(({ window }) => !window.isDestroyed());
  if (!overlay) return Promise.resolve(null);
  const { displayBounds, pointMapping } = capture;
  const toImagePoint = (point) => ({
    x: ((point.x - displayBounds.x) * pointMapping.pixelPerDipX - pointMapping.originX) * (pointMapping.imageWidth / pointMapping.sourceWidth),
    y: ((point.y - displayBounds.y) * pointMapping.pixelPerDipY - pointMapping.originY) * (pointMapping.imageHeight / pointMapping.sourceHeight),
  });
  const composeId = ++nextInkComposeId;
  return new Promise((resolve) => {
    const timeout = setTimeout(() => finish(null), 4000);
    function finish(result) {
      clearTimeout(timeout);
      ipcMain.removeListener("ink-composed", onComposed);
      resolve(result);
    }
    function onComposed(event, result = {}) {
      if (event.sender !== overlay.window.webContents || result.composeId !== composeId) return;
      if (result.error) console.warn("⚠️ Could not draw the marks onto the screenshot:", result.error);
      finish(result.imageBase64 || null);
    }
    ipcMain.on("ink-composed", onComposed);
    overlay.window.webContents.send("ink-compose", {
      composeId,
      imageBase64: capture.base64Image,
      mediaType: capture.mediaType,
      strokes: strokes.map((stroke) => stroke.map(toImagePoint)),
      lineWidth: Math.max(3, Math.round(4 * pointMapping.pixelPerDipX * (pointMapping.imageWidth / pointMapping.sourceWidth))),
    });
  });
}

/**
 * The images sent to Claude: each screen, and right after any screen the user
 * drew on, the same screen with their marks. Pointing still uses the clean
 * screens' numbers, so the marked copies never shift :screenN.
 */
async function buildImagesWithInk(screenCaptures, strokes) {
  if (!strokes.length) return screenCaptures;
  const images = [];
  for (const [index, capture] of screenCaptures.entries()) {
    images.push(capture);
    const bounds = capture.displayBounds;
    const strokesOnScreen = strokes.filter((stroke) => stroke.some((point) =>
      point.x >= bounds.x && point.x < bounds.x + bounds.width && point.y >= bounds.y && point.y < bounds.y + bounds.height));
    if (!strokesOnScreen.length || !capture.pointMapping) continue;
    const markedImage = await composeInkOntoCapture(capture, strokesOnScreen);
    if (!markedImage) continue;
    if (process.env.SARAS_TEST_OUTPUT_DIR) {
      fs.writeFileSync(path.join(process.env.SARAS_TEST_OUTPUT_DIR, `marked-screen-${index + 1}.jpg`), Buffer.from(markedImage, "base64"));
    }
    const screenName = screenCaptures.length === 1 ? "the screen above" : `screen ${index + 1} above`;
    images.push({
      base64Image: markedImage,
      mediaType: "image/jpeg",
      label: `the same image as ${screenName}, with red marks the user drew while asking. the marks show what they mean by "this", "here" or "this part". read text from the clean image; use the clean image's coordinates (and its screen number) for pointing and [MARK] tags.`,
    });
  }
  return images;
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
    const overlay = { window: overlayWindow, displayBounds, displayId: display.id, acceptsMouse: false };
    overlayWindow.once("ready-to-show", () => {
      // Bounds can drift on mixed-DPI setups during creation; re-pin them.
      overlayWindow.setBounds(displayBounds);
      if (areOverlaysVisible) overlayWindow.showInactive();
      if (isInkModeOn) {
        updateOverlayMouseInput(overlay, true);
        overlayWindow.webContents.send("ink-mode", { enabled: true });
      }
    });

    overlayWindows.push(overlay);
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
      voiceState !== "idle" || isTextToSpeechPlaying || activePointingAnimation !== null || activeScreenMarks.length > 0;
    if (isInteractionStillRunning) {
      transientHideTimer = setTimeout(checkIfInteractionFinished, 250);
      return;
    }
    transientHideTimer = setTimeout(() => {
      if (!configuration.showSarasAlways && voiceState === "idle") hideOverlays();
    }, 1000);
  }, 250);
}

let indicatorDisplayId = null;
let dockRecording = false;
let dockRecordingTimeout;

function setVoiceState(newVoiceState) {
  if (newVoiceState !== "listening") {
    dockRecording = false;
    clearTimeout(dockRecordingTimeout);
  }
  if (newVoiceState === "idle") indicatorDisplayId = null;
  else if (voiceState === "idle" || newVoiceState === "listening") {
    indicatorDisplayId = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id;
  }
  voiceState = newVoiceState;
  sendToCaptionWindow("chat-status", { state: voiceState });
  if (voiceState === "idle" || voiceState === "listening") sendChatHistory();
  // Keep the user's drawing up during the answer, then clear it.
  if (voiceState === "idle" && inkStrokes.length) {
    clearTimeout(inkClearTimer);
    inkClearTimer = setTimeout(() => {
      if (voiceState === "idle") clearInk();
    }, 5000);
  }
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
  const shouldRegister = !isAppQuitting && (areaSelectionActive || dockRecording || (activeTurn &&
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
  else if (dockRecording) handlePushToTalkCancelled("Escape pressed");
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
  } else if (!turn.isScripted) {
    conversationHistory.push({ userTranscript: turn.userTranscript, assistantResponse: "" });
    if (conversationHistory.length > 10) conversationHistory = conversationHistory.slice(-10);
  }
  // Keep what the user already heard of the interrupted answer.
  if (turn.chatEntry && !turn.chatEntry.answer) {
    turn.chatEntry.answer = activeCaptionText.slice(0, activeCaptionVisibleCharacters).trim();
    turn.chatEntry.stopped = true;
  }
  activeTurn = null;
  stopAllSpeech();
  hideCaptionImmediately();
  activePointingAnimation = null;
  activeScreenMarks = [];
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

const selectedAreaChipSize = { width: 164, height: 48 };

function showSelectedAreaChip() {
  if (!pendingSelectedArea || isAppQuitting) return;
  if (selectedAreaChipWindow && !selectedAreaChipWindow.isDestroyed()) {
    selectedAreaChipWindow.showInactive();
    return;
  }
  selectedAreaChipWindow = new BrowserWindow({
    ...selectedAreaChipSize,
    minWidth: selectedAreaChipSize.width,
    maxWidth: selectedAreaChipSize.width,
    minHeight: selectedAreaChipSize.height,
    maxHeight: selectedAreaChipSize.height,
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
  const { width, height } = selectedAreaChipSize;
  const x = Math.max(area.x, Math.min(area.x + area.width - width, Math.round(buddyPosition.x + 26)));
  const y = Math.max(area.y, Math.min(area.y + area.height - height, Math.round(buddyPosition.y + 24)));
  const bounds = selectedAreaChipWindow.getBounds();
  // setBounds with a fixed size: repeated setPosition calls make the window
  // grow a pixel at a time on Windows displays scaled above 100%.
  if (bounds.x !== x || bounds.y !== y || bounds.width !== selectedAreaChipSize.width || bounds.height !== selectedAreaChipSize.height) {
    selectedAreaChipWindow.setBounds({ x, y, ...selectedAreaChipSize }, false);
  }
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
  if (activeScreenMarks.length) {
    const now = Date.now();
    activeScreenMarks = activeScreenMarks.filter((mark) => now - mark.shownAt < screenMarkLifetimeMs);
  }
  if (!areOverlaysVisible) return;

  const frameTime = Date.now();
  const frame = {
    screenMarks: activeScreenMarks.map((mark) => ({ ...mark, ageMs: frameTime - mark.shownAt, lifetimeMs: screenMarkLifetimeMs })),
    buddyX: buddyPosition.x,
    buddyY: buddyPosition.y,
    headingRadians: buddyHeadingRadians,
    voiceState,
    showIdleIndicator: configuration.showSarasAlways,
    dockRecording,
    audioLevel: latestAudioLevel,
    pointingLabel,
    statusBubbleText,
  };
  const targetDisplayId = overlayWindows.some(({ displayId }) => displayId === indicatorDisplayId)
    ? indicatorDisplayId : screen.getDisplayNearestPoint(cursorPoint).id;
  for (const overlay of overlayWindows) {
    const { window, displayId, displayBounds } = overlay;
    if (isAppQuitting || window.isDestroyed()) continue;
    const showVoiceIndicator = displayId === targetDisplayId;
    const dockVisible = showVoiceIndicator && (voiceState !== "idle" || configuration.showSarasAlways);
    const overDock = dockVisible && cursorPoint.x >= displayBounds.x && cursorPoint.x < displayBounds.x + 28
      && Math.abs(cursorPoint.y - (displayBounds.y + displayBounds.height / 2)) < 22;
    updateOverlayMouseInput(overlay, isInkModeOn || overDock);
    window.webContents.send("overlay-frame", { ...frame, showVoiceIndicator });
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
    messages.push({ role: "assistant", content: compactReplyForHistory(exchange.assistantResponse) });
  }
  messages.push({ role: "user", content: currentUserContentBlocks });

  const requestBody = {
    model: configuration.model,
    max_tokens: 8000,
    stream: true,
    system: buildSystemPrompt({
      allowThreeD: configuration.useVisual3D,
      languageCode: configuration.speechToTextLanguageCode,
    }),
    output_config: { effort: configuration.effort },
    messages,
  };
  // Leaving "thinking" out still lets current models think. Sonnet 5.5 turns it
  // off only with "between_tools" (effort high or below); Opus 5.5 can't turn
  // it off, so low effort is the only lever there.
  if (configuration.useThinking) requestBody.thinking = { type: "adaptive" };
  else if (/sonnet-5-5/.test(configuration.model)) requestBody.thinking = { type: "between_tools" };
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
const hindiScriptPattern = /\p{Script=Devanagari}/u;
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
async function fetchSarvamSpeechAudio(text, languageCode, abortSignal, pace = configuration.textToSpeechPace) {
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
      pace,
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

/**
 * Speaks a Claude reply while it is still streaming. Each finished sentence
 * (or batch of sentences) goes to Sarvam right away; requests run in
 * parallel but play strictly in order. The first audio usually starts a
 * couple of seconds after Claude's first sentence, instead of after the
 * whole reply plus one long TTS request.
 *
 * push(fullTextSoFar) is called on every text delta; finish(fullText) once
 * the stream ends. The reply is run through parseReply, so board, visual,
 * mark and point tags are never read aloud, and a tag that is still
 * streaming holds speech back until it closes.
 *
 * Visual events (board steps, cards, screen marks) are revealed through
 * onVisualEvent when playback reaches the sentence they were written before:
 * the main process calls revealUpTo() with the audio's caption progress.
 */
function createStreamingSpeaker(responseAbortSignal, turnId, onVisualEvent = () => {}) {
  let consumedLength = 0;
  let spokenText = "";
  let languageCode = null;
  let hasStartedPlayback = false;
  let speechError = null;
  let queuedChunkCount = 0;
  let playbackChain = Promise.resolve();
  // Maps reply positions (speakable text) to caption positions (spokenText).
  const chunkRanges = [];
  const pendingVisualEvents = [];
  let handledEventCount = 0;
  let heardCaptionCharacters = -1;
  let isEverythingQueued = false;
  // Explaining mode: set once the reply opens a board, a step, a card or a model.
  let isExplaining = false;
  // Reply positions where a new board step starts; speech is cut there and
  // the player pauses briefly before the sentence that comes with the step.
  const stepOffsets = [];
  let pauseBeforeNextChunk = false;

  function captionPositionForOffset(offset) {
    for (const range of chunkRanges) {
      if (offset >= range.rawStart && offset < range.rawEnd) {
        const fraction = (offset - range.rawStart) / Math.max(1, range.rawEnd - range.rawStart);
        return range.captionStart + Math.floor(fraction * (range.captionEnd - range.captionStart));
      }
    }
    // Past every queued sentence: it belongs to text not spoken yet.
    return isEverythingQueued ? spokenText.length : null;
  }

  function revealDueVisualEvents() {
    while (pendingVisualEvents.length) {
      const position = captionPositionForOffset(pendingVisualEvents[0].offset);
      if (position === null || position > heardCaptionCharacters) break;
      onVisualEvent(pendingVisualEvents.shift());
    }
  }

  function takeNewVisualEvents(events) {
    for (const event of events.slice(handledEventCount)) {
      if (event.type !== "mark" && event.type !== "cue") isExplaining = true;
      if ((event.type === "step" || event.type === "visual") && event.offset > 0) stepOffsets.push(event.offset);
      // A new board can open straight away (it shows only a title); steps wait for the voice.
      if (event.type === "scene" || (event.type === "board" && pendingVisualEvents.length === 0)) onVisualEvent(event);
      else pendingVisualEvents.push(event);
    }
    handledEventCount = events.length;
    revealDueVisualEvents();
  }

  function queueChunk(rawChunk, rawStart, rawEnd, localAudioPath = null) {
    const textChunk = rawChunk.trim();
    const pauseBeforeMs = pauseBeforeNextChunk && textChunk ? Math.max(0, configuration.boardStepPauseMs || 0) : 0;
    if (textChunk) pauseBeforeNextChunk = false;
    const pace = isExplaining ? (configuration.textToSpeechExplainPace || configuration.textToSpeechPace) : configuration.textToSpeechPace;
    if (!textChunk) {
      chunkRanges.push({ rawStart, rawEnd, captionStart: spokenText.length, captionEnd: spokenText.length });
      return;
    }
    // Keep the chosen Indian-language voice across short code-mixed chunks.
    if (hindiScriptPattern.test(textChunk)) languageCode = "hi-IN";
    else if (tamilScriptPattern.test(textChunk)) languageCode = "ta-IN";
    const chunkLanguageCode = languageCode || "en-IN";
    const captionStart = spokenText ? spokenText.length + 1 : 0;
    spokenText = spokenText ? `${spokenText} ${textChunk}` : textChunk;
    const captionEnd = spokenText.length;
    chunkRanges.push({ rawStart, rawEnd, captionStart, captionEnd });
    queuedChunkCount += 1;

    // Start the request now; play it only after every earlier chunk.
    const audioPromise = localAudioPath
      ? fs.promises.readFile(localAudioPath, { signal: responseAbortSignal }).then((bytes) => [new Uint8Array(bytes)])
      : fetchSarvamSpeechAudio(textChunk, chunkLanguageCode, responseAbortSignal, pace);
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
          pauseBeforeMs: audioIndex === 0 && hasStartedPlayback ? pauseBeforeMs : 0,
        });
        hasStartedPlayback = true;
      }
    });
  }

  /** Queues speakable text from consumedLength up to `endOffset`, cutting it
   *  wherever a board step starts so a pause can go there. */
  function queueSpeakableUpTo(speakableText, endOffset) {
    while (consumedLength < endOffset) {
      const cut = stepOffsets.filter((offset) => offset > consumedLength && offset < endOffset).sort((a, b) => a - b)[0];
      const pieceEnd = cut ?? endOffset;
      queueText(speakableText.slice(consumedLength, pieceEnd), consumedLength);
      consumedLength = pieceEnd;
      if (cut !== undefined) pauseBeforeNextChunk = true;
    }
  }

  /** Queues `text` (which starts at reply position `baseOffset`) in request-sized pieces. */
  function queueText(text, baseOffset) {
    const pieces = splitTextForTextToSpeech(text);
    if (!pieces.length) {
      if (text) queueChunk("", baseOffset, baseOffset + text.length);
      return;
    }
    let searchFrom = 0;
    pieces.forEach((piece, pieceIndex) => {
      const foundAt = text.indexOf(piece, searchFrom);
      const pieceEnd = pieceIndex === pieces.length - 1
        ? text.length
        : (foundAt === -1 ? searchFrom : foundAt) + piece.length;
      queueChunk(piece, baseOffset + searchFrom, baseOffset + pieceEnd);
      searchFrom = pieceEnd;
    });
  }

  return {
    push(fullTextSoFar) {
      if (responseAbortSignal.aborted) return;
      const { speakable: speakableText, events } = parseReply(fullTextSoFar);
      takeNewVisualEvents(events);
      if (speechError) return;
      const pendingText = speakableText.slice(consumedLength);
      let lastBoundaryEnd = 0;
      for (const match of pendingText.matchAll(sentenceBoundaryPattern)) lastBoundaryEnd = match.index + match[0].length;
      if (lastBoundaryEnd === 0) return;
      // While explaining, a step boundary is reason enough to speak what came before it.
      const reachesStep = stepOffsets.some((offset) => offset > consumedLength && offset <= consumedLength + lastBoundaryEnd);
      if (queuedChunkCount > 0 && lastBoundaryEnd < minimumLaterSpeechChunkCharacters && !reachesStep) return;
      queueSpeakableUpTo(speakableText, consumedLength + lastBoundaryEnd);
    },

    /** Speaks whatever is left, waits for every request, then closes the queue. */
    async finish(fullText, recordedClips = null) {
      if (responseAbortSignal.aborted) return;
      const { speakable: finalSpeakableText, events } = parseReply(fullText, { final: true });
      takeNewVisualEvents(events);
      if (recordedClips) {
        let offset = 0;
        let clipIndex = 0;
        for (const end of [...events.map((event) => event.offset), finalSpeakableText.length]) {
          if (end <= offset) continue;
          const segment = finalSpeakableText.slice(offset, end);
          if (segment.trim()) {
            const clip = recordedClips[clipIndex++];
            queueChunk(clip.text, offset, end, clip.path);
          } else queueChunk("", offset, end);
          offset = end;
        }
      } else if (!speechError) queueSpeakableUpTo(finalSpeakableText, finalSpeakableText.length);
      isEverythingQueued = true;
      takeNewVisualEvents(events);
      await playbackChain;
      if (responseAbortSignal.aborted) return;
      if (speechError) console.warn("⚠️ Sarvam text-to-speech error:", speechError.message);
      if (hasStartedPlayback) {
        sendToAudioEngine("tts-input-complete", { turnId });
      } else if (speechError && spokenText) {
        // The Windows voice reports no progress, so reveal on the same
        // estimated timing the caption uses (about 70 ms per character).
        setVoiceState("responding");
        const estimatedDurationMs = Math.max(1200, spokenText.length * 70);
        const startedAt = Date.now();
        const revealTimer = setInterval(() => {
          const progress = Math.min(1, (Date.now() - startedAt) / estimatedDurationMs);
          this.revealUpTo(Math.floor(spokenText.length * progress));
        }, 100);
        try {
          await speakWithWindowsVoice(spokenText, spokenText);
        } finally {
          clearInterval(revealTimer);
          if (!responseAbortSignal.aborted) this.revealAll();
        }
      } else {
        this.revealAll();
      }
    },

    /** Called with the caption progress of the audio that is playing. */
    revealUpTo(captionCharacters) {
      heardCaptionCharacters = Math.max(heardCaptionCharacters, captionCharacters);
      revealDueVisualEvents();
    },

    /** Shows every remaining visual (speech ended, failed, or was skipped). */
    revealAll() {
      isEverythingQueued = true;
      heardCaptionCharacters = Infinity;
      revealDueVisualEvents();
    },

    /** Drops anything not yet played (used when the reply turns out to be a refusal). */
    discard() {
      speechError = speechError || new Error("discarded");
      pendingVisualEvents.length = 0;
    },
  };
}

// MARK: - Visual Board And Screen Marks

/** The capture a tag's coordinates refer to: its :screenN, else the cursor screen. */
function captureForScreenNumber(screenCaptures, screenNumber, isSelectedArea) {
  if (screenNumber && screenNumber >= 1 && screenNumber <= screenCaptures.length) return screenCaptures[screenNumber - 1];
  return isSelectedArea ? screenCaptures[0] : screenCaptures.find((capture) => capture.isCursorScreen);
}

/**
 * Converts screenshot pixel coordinates (top-left origin) to global screen
 * DIPs: scale to the display's DIP bounds, then offset by its origin.
 */
function mapCapturePointToGlobal(capture, x, y) {
  const clampedX = Math.max(0, Math.min(x, capture.screenshotWidthInPixels));
  const clampedY = Math.max(0, Math.min(y, capture.screenshotHeightInPixels));
  const displayBounds = capture.displayBounds;
  const pointMapping = capture.pointMapping;
  if (pointMapping) {
    return {
      x: displayBounds.x + (pointMapping.originX + clampedX * (pointMapping.sourceWidth / pointMapping.imageWidth)) / pointMapping.pixelPerDipX,
      y: displayBounds.y + (pointMapping.originY + clampedY * (pointMapping.sourceHeight / pointMapping.imageHeight)) / pointMapping.pixelPerDipY,
    };
  }
  return {
    x: displayBounds.x + clampedX * (displayBounds.width / capture.screenshotWidthInPixels),
    y: displayBounds.y + clampedY * (displayBounds.height / capture.screenshotHeightInPixels),
  };
}

function addScreenMark(turn, mark) {
  const capture = captureForScreenNumber(turn.screenCaptures || [], mark.screenNumber, turn.isSelectedArea);
  if (!capture) return;
  const [a, b, c, d] = mark.numbers;
  let points;
  let radius = 0;
  if (mark.kind === "circle") {
    points = [mapCapturePointToGlobal(capture, a, b)];
    const edge = mapCapturePointToGlobal(capture, a + c, b);
    radius = Math.max(12, Math.abs(edge.x - points[0].x));
  } else if (mark.kind === "box") {
    points = [mapCapturePointToGlobal(capture, a, b), mapCapturePointToGlobal(capture, a + c, b + d)];
  } else {
    points = [mapCapturePointToGlobal(capture, a, b), mapCapturePointToGlobal(capture, c, d)];
  }
  activeScreenMarks.push({ kind: mark.kind, points, radius, label: mark.label, shownAt: Date.now() });
  showOverlays();
}

/** Puts one revealed visual event on the board or the screen. */
function handleVisualEvent(turn, event) {
  if (!isCurrentTurn(turn) || !board) return;
  console.log(`🧮 +${Date.now() - turn.startedAt} ms ${event.type}${event.kind ? `/${event.kind}` : ""}: ${String(event.content || event.title || event.label || "").slice(0, 48)}`);
  const ensureBoardStarted = (title = "") => {
    if (!turn.hasBoard) {
      board.reset(title);
      turn.hasBoard = true;
    }
  };
  if (event.type === "scene") {
    if (configuration.useVisual3D) {
      board.sceneCommand(event.command);
      turn.hasBoard = true;
    }
  } else if (event.type === "board") {
    // A title that comes after this answer already put something on the board
    // only renames it; clearing would wipe a card or steps from seconds ago.
    if (turn.hasBoard) board.setTitle(event.title);
    else ensureBoardStarted(event.title);
  } else if (event.type === "step") {
    ensureBoardStarted();
    board.addStep(event.kind, event.content);
    if (event.kind === "math") showCaptionFormula(event.content);
  } else if (event.type === "visual") {
    ensureBoardStarted();
    board.addVisual(event.html, event.title);
  } else if (event.type === "mark") {
    addScreenMark(turn, event);
  } else if (event.type === "cue") {
    board.cue(event.name);
  }
}

// MARK: - Push To Talk

function handlePushToTalkPressed(fromDock = false) {
  if (dockRecording) handlePushToTalkCancelled("keyboard shortcut pressed");
  pushToTalkSessionCounter += 1;
  pushToTalkPressedAt = Date.now();
  const sessionId = pushToTalkSessionCounter;

  if (areaSelectionActive) cancelAreaSelection();
  console.log(`🎙️ Listening${activeTurn ? " (stopping the current reply)" : ""}`);
  if (activeTurn) cancelCurrentReply();
  else {
    currentResponseAbortController?.abort();
    currentResponseAbortController = null;
  }
  stopAllSpeech();
  hideCaptionImmediately();
  activePointingAnimation = null;
  activeScreenMarks = [];
  statusBubbleText = "";
  clearInk();

  showOverlays();
  dockRecording = fromDock;
  setVoiceState("listening");
  latestAudioLevel = 0;
  sendToAudioEngine("recording-start", { sessionId, liveTranscriptionURL: buildLiveTranscriptionURL() });
  if (fromDock) {
    dockRecordingTimeout = setTimeout(() => {
      if (dockRecording && sessionId === pushToTalkSessionCounter) void handlePushToTalkReleased();
    }, 29000);
  }
}

async function handlePushToTalkReleased() {
  setInkMode(false);
  const heldSeconds = (Date.now() - pushToTalkPressedAt) / 1000;
  if (voiceState !== "listening") {
    console.warn(`⚠️ Keys released while Saras was "${voiceState}", not listening; ignored`);
    return;
  }
  const sessionId = pushToTalkSessionCounter;
  setVoiceState("processing");

  const finishedRecording = await new Promise((resolve) => {
    resolvePendingRecording = resolve;
    sendToAudioEngine("recording-finish", { sessionId });
    // Hard ceiling in case the audio window never answers (it may wait up
    // to 2.5 s for the live transcript).
    setTimeout(() => {
      if (resolvePendingRecording === resolve) console.warn("⏳ The audio window didn't return the recording within 8 s");
      resolve(null);
    }, 8000);
  });
  resolvePendingRecording = null;
  if (sessionId !== pushToTalkSessionCounter || isAppQuitting) return;

  // The keys were clearly held, but no audio came back: the audio engine is
  // stuck. Restart it and say so, instead of going quiet.
  const recordedSeconds = finishedRecording?.recordedSeconds ?? 0;
  if (heldSeconds >= 0.7 && recordedSeconds < 0.4) {
    console.warn(`⚠️ Held the keys ${heldSeconds.toFixed(1)} s but ${finishedRecording ? `the microphone recorded only ${recordedSeconds.toFixed(2)} s` : "no recording came back"}; restarting the audio engine`);
    restartAudioEngine();
    setVoiceState("idle");
    showStatusBubble("the mic didn't pick that up, so I restarted it. try again", 4000);
    scheduleTransientHideIfNeeded();
    return;
  }
  // Ignore accidental taps: nothing worth transcribing.
  if (!finishedRecording || recordedSeconds < 0.4) {
    console.log(`🤏 Ignored a ${heldSeconds.toFixed(1)} s tap`);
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
    console.log("🤷 The transcript came back empty");
    setVoiceState("idle");
    showStatusBubble("didn't catch that — try again", 3000);
    scheduleTransientHideIfNeeded();
    return;
  }
  console.log(`🎙️ Transcript: "${transcript}"`);
  sendTranscriptToClaudeWithScreenshot(transcript);
}

function handlePushToTalkCancelled(reason = "") {
  console.log(`✋ Push-to-talk cancelled${reason ? ` (${reason})` : ""}`);
  setInkMode(false);
  clearInk();
  sendToAudioEngine("recording-cancel", { sessionId: pushToTalkSessionCounter });
  setVoiceState("idle");
  scheduleTransientHideIfNeeded();
}

/**
 * Global Ctrl + Alt hold detection via a low-level keyboard hook (the Windows
 * equivalent of the Mac app's listen-only CGEvent tap). Pressing any other
 * key other than D while holding the combo cancels the session, so ordinary shortcuts like
 * Ctrl+Alt+T don't trigger a question.
 */
// Windows silently removes a low-level keyboard hook whose thread misses its
// deadline (for example while the machine is busy), and never tells the app.
// So while the keys are held, a tiny PowerShell helper also watches the real
// Ctrl and Alt state; if the hook misses the release, the helper reports it
// and the hook is reinstalled.
const keyReleaseWatcherScript = `
Add-Type -Namespace SarasKeys -Name Native -MemberDefinition '[DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);'
while (($line = [Console]::In.ReadLine()) -ne $null) {
  if ($line -ne 'watch') { continue }
  while ((([SarasKeys.Native]::GetAsyncKeyState(0x11) -band 0x8000) -ne 0) -and (([SarasKeys.Native]::GetAsyncKeyState(0x12) -band 0x8000) -ne 0)) { Start-Sleep -Milliseconds 30 }
  [Console]::Out.WriteLine('released')
  [Console]::Out.Flush()
}`;

function startKeyReleaseWatcher(onReleased) {
  if (process.platform !== "win32") return null;
  let watcher = null;
  const launch = () => {
    watcher = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", keyReleaseWatcherScript],
      { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    let buffered = "";
    watcher.stdout.on("data", (data) => {
      buffered += data.toString();
      let newline;
      while ((newline = buffered.indexOf("\n")) !== -1) {
        const line = buffered.slice(0, newline).trim();
        buffered = buffered.slice(newline + 1);
        if (line === "released") onReleased();
      }
    });
    watcher.on("exit", () => {
      watcher = null;
      if (!isAppQuitting) setTimeout(launch, 2000);
    });
  };
  launch();
  return {
    watch() {
      try { watcher?.stdin.write("watch\n"); } catch { /* restarting */ }
    },
    stop() {
      const current = watcher;
      watcher = null;
      current?.kill();
    },
  };
}

function enableDrawingForQuestion() {
  if (voiceState !== "listening" || isInkModeOn) return;
  setInkMode(true);
  if (inkHintShownCount < 3) {
    inkHintShownCount += 1;
    showStatusBubble("talk, and drag the mouse to circle what you mean", 2600);
  }
}

function startGlobalPushToTalkHook() {
  let isControlHeld = false;
  let isAltHeld = false;
  let isShiftHeld = false;
  let isShortcutActive = false;

  const isControlKey = (keycode) => keycode === UiohookKey.Ctrl || keycode === UiohookKey.CtrlRight;
  const isAltKey = (keycode) => keycode === UiohookKey.Alt || keycode === UiohookKey.AltRight;
  const isShiftKey = (keycode) => keycode === UiohookKey.Shift || keycode === UiohookKey.ShiftRight;

  uIOhook.on("keydown", (event) => {
    if (process.env.SARAS_DEBUG_KEYS) console.log(`⌨️ down ${event.keycode} active=${isShortcutActive}`);
    if (isControlKey(event.keycode)) {
      isControlHeld = true;
    } else if (isAltKey(event.keycode)) {
      isAltHeld = true;
    } else if (event.keycode === UiohookKey.D && isShortcutActive && isControlHeld && isAltHeld && !isShiftHeld && !event.metaKey) {
      enableDrawingForQuestion();
      return;
    } else if (isShiftKey(event.keycode)) {
      isShiftHeld = true;
      if (isShortcutActive) {
        isShortcutActive = false;
        handlePushToTalkCancelled("Shift pressed");
      }
      return;
    } else {
      if (isShortcutActive) {
        isShortcutActive = false;
        handlePushToTalkCancelled(`key ${event.keycode} pressed`);
      }
      return;
    }
    if (isControlHeld && isAltHeld && !isShiftHeld && !isShortcutActive) {
      isShortcutActive = true;
      const startedAt = performance.now();
      handlePushToTalkPressed();
      keyReleaseWatcher?.watch();
      if (process.env.SARAS_DEBUG_KEYS) console.log(`⌨️ press handled in ${(performance.now() - startedAt).toFixed(0)} ms`);
    }
  });

  uIOhook.on("keyup", (event) => {
    if (process.env.SARAS_DEBUG_KEYS) console.log(`⌨️ up ${event.keycode} active=${isShortcutActive}`);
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

  const restartHook = (reason) => {
    console.log(`⌨️ Reinstalling the keyboard hook (${reason})`);
    try {
      uIOhook.stop();
    } catch { /* already stopped */ }
    isControlHeld = isAltHeld = isShiftHeld = false;
    try {
      uIOhook.start();
    } catch (error) {
      console.warn("⚠️ Could not restart the keyboard hook:", error.message);
    }
  };

  keyReleaseWatcher = startKeyReleaseWatcher(() => {
    if (!isShortcutActive) return; // the hook already handled the release
    isShortcutActive = false;
    console.warn("⚠️ The keyboard hook missed the key release; the backup caught it");
    handlePushToTalkReleased();
    setTimeout(() => restartHook("it missed a key release"), 50);
  });

  // A hook Windows dropped while idle would ignore the next press entirely,
  // so refresh it now and then when nothing is held.
  setInterval(() => {
    if (!isShortcutActive && !isControlHeld && !isAltHeld && voiceState === "idle") {
      try { uIOhook.stop(); uIOhook.start(); } catch { /* next time */ }
    }
  }, 60000);

  if (process.env.SARAS_DEBUG_KEYS) {
    // Reports main-thread stalls, which make Windows drop the keyboard hook.
    let expectedAt = Date.now() + 50;
    setInterval(() => {
      const lag = Date.now() - expectedAt;
      if (lag > 150) console.log(`🐢 main thread stalled ${lag} ms (state ${voiceState})`);
      expectedAt = Date.now() + 50;
    }, 50);
  }
}

// MARK: - AI Response Pipeline

/** Plays a canned reply through the same pipeline, as if Claude were streaming it. */
async function streamScriptedResponse(responseText, abortSignal, onTextDelta) {
  for (let length = 0; length < responseText.length;) {
    await new Promise((resolve) => setTimeout(resolve, 18));
    if (abortSignal.aborted) throw new Error("aborted");
    length = Math.min(responseText.length, length + 6);
    onTextDelta(responseText.slice(0, length));
  }
  return { responseText, stopReason: "end_turn" };
}

function playBoardDemo() {
  if (areaSelectionActive) cancelAreaSelection();
  sendTranscriptToClaudeWithScreenshot("(board demo)", { scriptedResponse: boardDemoReply });
}

function playDiagramDemo() {
  if (areaSelectionActive) cancelAreaSelection();
  sendTranscriptToClaudeWithScreenshot("(diagram demo)", { scriptedResponse: planeDemoReply });
}

function playDesktopShowcase() {
  if (areaSelectionActive) cancelAreaSelection();
  if (!board.isEnabled()) board.setEnabled(true);
  const { flight } = require("../web/demo-narration.json");
  const recordedClips = flight.map((text, index) => ({
    text, path: path.join(__dirname, "..", "web", "audio", `flight-${index + 1}.mp3`),
  }));
  void sendTranscriptToClaudeWithScreenshot("How does a plane fly?", { scriptedResponse: planeDemoReply, recordedClips });
}

async function sendTranscriptToClaudeWithScreenshot(transcript, { scriptedResponse = null, recordedClips = null } = {}) {
  if (activeTurn) cancelCurrentReply();
  else currentResponseAbortController?.abort();
  stopAllSpeech();
  hideCaptionImmediately();
  activeScreenMarks = [];
  const responseAbortController = new AbortController();
  currentResponseAbortController = responseAbortController;
  const turn = {
    id: ++nextTurnId,
    startedAt: Date.now(),
    userTranscript: transcript,
    cancelled: false,
    historyEntry: null,
    speaker: null,
    screenCaptures: [],
    isSelectedArea: false,
    hasBoard: false,
    isScripted: Boolean(scriptedResponse),
    chatEntry: { question: transcript, answer: "", stopped: false },
  };
  activeTurn = turn;
  chatLog.push(turn.chatEntry);
  if (chatLog.length > 40) chatLog = chatLog.slice(-40);
  sendToCaptionWindow("chat-question", { text: transcript });

  showOverlays();
  setVoiceState("processing");

  try {
    if (selectedAreaCapturePromise) await selectedAreaCapturePromise;
    if (responseAbortController.signal.aborted || !isCurrentTurn(turn)) return;
    const selectedArea = scriptedResponse ? null : pendingSelectedArea;
    if (selectedArea) discardSelectedArea();
    const screenCaptures = scriptedResponse ? [] : selectedArea ? selectedArea.images : await captureAllScreensAsJPEG();
    if (responseAbortController.signal.aborted || !isCurrentTurn(turn)) return;
    const strokes = selectedArea || scriptedResponse ? [] : inkStrokes.slice();
    const imagesForClaude = await buildImagesWithInk(screenCaptures, strokes);
    if (strokes.length) console.log(`✏️ Sending ${strokes.length} drawn stroke(s) with the question`);
    if (responseAbortController.signal.aborted || !isCurrentTurn(turn)) return;
    turn.screenCaptures = screenCaptures;
    turn.isSelectedArea = Boolean(selectedArea);

    const streamingSpeaker = createStreamingSpeaker(responseAbortController.signal, turn.id,
      (event) => handleVisualEvent(turn, event));
    turn.speaker = streamingSpeaker;
    const onTextDelta = (textSoFar) => streamingSpeaker.push(textSoFar);
    const { responseText, stopReason } = scriptedResponse
      ? (recordedClips ? { responseText: scriptedResponse, stopReason: "end_turn" }
        : await streamScriptedResponse(scriptedResponse, responseAbortController.signal, onTextDelta))
      : await streamClaudeResponse({
        labeledImages: imagesForClaude,
        userPrompt: transcript,
        abortSignal: responseAbortController.signal,
        selectedArea: Boolean(selectedArea),
        annotatedArea: Boolean(selectedArea?.annotatedArea),
        onTextDelta,
      });
    if (responseAbortController.signal.aborted || !isCurrentTurn(turn)) return;

    if (stopReason === "refusal") {
      streamingSpeaker.discard();
      stopAllSpeech();
      setVoiceState("responding");
      await speakWithWindowsVoice("sorry, i can't help with that one.");
      return;
    }

    // Board, visual and mark tags may sit anywhere; the point tag is parsed from
    // the spoken text with every other tag removed.
    const parsedReply = parseReply(responseText, { final: true });
    const parseResult = parsePointingCoordinates(`${parsedReply.speakable.trim()} ${parsedReply.pointTag}`.trim());
    const spokenText = parseResult.spokenText.replace(/[ \t]*\n[ \t\n]*/g, " ");

    // Pick the capture Claude referenced (screenN), else the cursor screen.
    const targetScreenCapture = captureForScreenNumber(screenCaptures, parseResult.screenNumber, Boolean(selectedArea));
    if (parseResult.coordinate && targetScreenCapture) {
      const globalTargetPoint = mapCapturePointToGlobal(targetScreenCapture, parseResult.coordinate.x, parseResult.coordinate.y);
      startPointingAnimation(globalTargetPoint, parseResult.elementLabel);
      console.log(`🎯 Pointing at "${parseResult.elementLabel || "element"}"`, globalTargetPoint);
    }

    if (!scriptedResponse) {
      // Keep the tags (so Claude remembers what it put on the board), minus card HTML.
      turn.historyEntry = { userTranscript: transcript, assistantResponse: compactReplyForHistory(responseText).trim() };
      conversationHistory.push(turn.historyEntry);
      if (conversationHistory.length > 10) {
        conversationHistory = conversationHistory.slice(-10);
      }
    }

    turn.chatEntry.answer = recordedClips ? recordedClips.map((clip) => clip.text).join(" ") : spokenText.trim();
    sendChatHistory();
    console.log(`🤖 Saras: ${spokenText}`);
    const boardEventCount = parsedReply.events.filter((event) => event.type !== "mark").length;
    if (boardEventCount) console.log(`🧮 Board: ${boardEventCount} item(s)`);
    await streamingSpeaker.finish(responseText, recordedClips);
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
  ipcMain.on("dock-dictate", (event) => {
    if (!areOverlaysVisible || !overlayWindows.some(({ window, acceptsMouse }) =>
      acceptsMouse && !window.isDestroyed() && window.webContents === event.sender)) return;
    if (dockRecording) void handlePushToTalkReleased();
    else if (voiceState === "idle" || voiceState === "responding") handlePushToTalkPressed(true);
  });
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
    activeTurn.speaker?.revealUpTo(0);
    if (voiceState === "processing" || voiceState === "idle") setVoiceState("responding");
  });

  ipcMain.on("tts-ended", (_event, { turnId } = {}) => {
    if (!activeTurn || activeTurn.id !== turnId || activeTurn.cancelled) return;
    isTextToSpeechPlaying = false;
    activeTurn.speaker?.revealAll();
    finishCaptionSpeech();
    // "processing" covers playback that failed before it ever started.
    if (voiceState === "responding" || voiceState === "processing") setVoiceState("idle");
    scheduleTransientHideIfNeeded();
  });

  ipcMain.on("tts-caption-progress", (_event, { turnId, visibleCharacters } = {}) => {
    if (activeTurn?.id !== turnId || activeTurn.cancelled) return;
    activeTurn.speaker?.revealUpTo(visibleCharacters);
    updateCaptionProgress(visibleCharacters);
  });

  ipcMain.on("ink-stroke", (event, { points } = {}) => {
    if (!overlayWindows.some(({ window }) => !window.isDestroyed() && window.webContents === event.sender)) return;
    if (!Array.isArray(points) || points.length < 2 || points.length > 5000) return;
    const cleanPoints = points.filter((point) => Number.isFinite(point?.x) && Number.isFinite(point?.y)).map(({ x, y }) => ({ x, y }));
    if (cleanPoints.length >= 2) inkStrokes.push(cleanPoints);
  });

  ipcMain.on("caption-set-expanded", (event, expanded) => {
    if (captionWindow && !captionWindow.isDestroyed() && event.sender === captionWindow.webContents) {
      setCaptionExpanded(Boolean(expanded));
    }
  });

  ipcMain.on("board-close", (event) => {
    if (board && event.sender.id === board.webContentsId()) board.hide();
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

function restartAudioEngine() {
  if (isAppQuitting) return;
  const oldWindow = audioEngineWindow;
  audioEngineWindow = null;
  if (oldWindow && !oldWindow.isDestroyed()) oldWindow.destroy();
  createAudioEngineWindow();
}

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
  // The audio window is hidden; surface its warnings and crashes in the log.
  audioEngineWindow.webContents.on("console-message", (_event, level, message) => {
    if (level >= 1) console.warn(`🔊 Audio: ${message}`);
  });
  const thisWindow = audioEngineWindow;
  audioEngineWindow.webContents.on("render-process-gone", (_event, details) => {
    if (thisWindow !== audioEngineWindow) return; // replaced on purpose
    console.warn(`🔊 Audio window stopped (${details.reason}); restarting it`);
    if (!isAppQuitting) setTimeout(restartAudioEngine, 500);
  });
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

/** 16x16 black triangle drawn into a raw BGRA bitmap (no icon file needed). */
function createTrayIconImage() {
  const iconSize = 16;
  const bitmap = Buffer.alloc(iconSize * iconSize * 4);
  for (let y = 0; y < iconSize; y++) {
    for (let x = 0; x < iconSize; x++) {
      // Cursor-style triangle: left edge, top edge, and a diagonal hypotenuse.
      const isInsideTriangle = x >= 1 && y >= 1 && x + y <= 15 && x <= 14 && y <= 14;
      const offset = (y * iconSize + x) * 4;
      if (isInsideTriangle) {
        bitmap[offset] = 0x12; // B
        bitmap[offset + 1] = 0x12; // G
        bitmap[offset + 2] = 0x12; // R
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
        label: "Open chat window",
        click: () => setCaptionExpanded(true),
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
        label: "Show board",
        type: "checkbox",
        checked: board ? board.isEnabled() : true,
        click: (menuItem) => {
          board?.setEnabled(menuItem.checked);
          refreshTrayMenu();
        },
      },
      {
        label: "3D diagrams",
        type: "checkbox",
        checked: configuration.useVisual3D,
        click: (menuItem) => {
          configuration.useVisual3D = menuItem.checked;
          saveConfiguration();
          if (menuItem.checked) board?.prewarm();
        },
      },
      { label: "Draw on screen: Ctrl + Alt + D", enabled: false },
      { label: "Play board demo", click: playBoardDemo },
      { label: "Play diagram demo", click: playDiagramDemo },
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
          chatLog = [];
          sendChatHistory();
          hideCaptionImmediately();
          board?.reset();
          board?.hide();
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
    app.getGPUInfo("complete").then((info) => {
      console.log("GPU diagnostics:", JSON.stringify({ devices: info.gpuDevice, renderer: info.auxAttributes?.glRenderer, features: app.getGPUFeatureStatus() }));
    }).catch((error) => console.warn("GPU diagnostics unavailable:", error.message));
    // Allow the hidden audio window to use the microphone.
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      callback(permission === "media");
    });
    session.defaultSession.setPermissionCheckHandler((_webContents, permission) => permission === "media");

    registerCardProtocol({ isThreeDAllowed: () => configuration.useVisual3D });
    board = createBoardController({
      settingsFilePath: path.join(app.getPath("userData"), "board.json"),
      preloadPath: path.join(__dirname, "preload.js"),
      // Keep the board off the chat window when it opens.
      avoidBounds: () => (captionWindow && !captionWindow.isDestroyed() && captionWindow.isVisible() ? captionWindow.getBounds() : null),
    });
    // Load the 3D engine in the hidden board shortly after start, so the first
    // model appears as soon as Claude sends it.
    if (configuration.useVisual3D) setTimeout(() => board?.prewarm(), 2500);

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
    if (process.argv.includes("--desktop-demo")) setTimeout(playDesktopShowcase, 900);
    else checkWorkerReachable();
    // Development aids: SARAS_DEMO_ON_START=1 plays the board demo after launch;
    // SARAS_TEST_QUESTION runs the end-to-end self-test in test/selfTest.js.
    if (process.env.SARAS_DEMO_ON_START) setTimeout(process.env.SARAS_DEMO_ON_START === "diagram" ? playDiagramDemo : playBoardDemo, 4000);
    if (process.env.SARAS_TEST_QUESTION) {
      const { runSelfTest } = require("../test/selfTest");
      setTimeout(() => runSelfTest({
        question: process.env.SARAS_TEST_QUESTION,
        setInkMode,
        getOverlayWindows: () => overlayWindows,
        ask: (question) => sendTranscriptToClaudeWithScreenshot(question),
      }).catch((error) => console.warn("🧪 Self-test failed:", error)), 4000);
    }

    console.log(`✨ Saras running. Worker: ${configuration.workerBaseURL}, model: ${configuration.model}`);
    console.log("   Hold Ctrl + Alt and talk. Right-click the tray icon for options.");
  });

  app.on("second-instance", (_event, argv) => {
    if (argv.includes("--desktop-demo")) void app.whenReady().then(playDesktopShowcase);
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
    clearTimeout(inkClearTimer);
    if (captionWindow && !captionWindow.isDestroyed()) captionSettings.bounds = captionWindow.getBounds();
    persistCaptionSettingsNow();
    board?.shutdown();
    closeAreaSelectionWindows();
    if (selectedAreaChipWindow && !selectedAreaChipWindow.isDestroyed()) selectedAreaChipWindow.destroy();
    selectedAreaChipWindow = null;

    try {
      uIOhook.removeAllListeners();
      uIOhook.stop();
    } catch {}
    keyReleaseWatcher?.stop();

    currentResponseAbortController?.abort();
    currentResponseAbortController = null;
    resolvePendingRecording?.(null);
    stopAllSpeech();

    tray?.destroy();
    tray = null;
  });
}
