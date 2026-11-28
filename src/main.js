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
  // Low effort keeps voice replies snappy. Thinking stays adaptive.
  effort: "low",
  showSarasAlways: true,
  // Sarvam speech-to-text: saaras:v4 in codemix mode keeps Tamil words in
  // Tamil script and English words in English ("unknown" = auto-detect).
  speechToTextModel: "saaras:v4",
  speechToTextMode: "codemix",
  speechToTextLanguageCode: "ta-IN",
  // Sarvam text-to-speech (bulbul). Replies with Tamil script use ta-IN,
  // English-only replies use en-IN.
  textToSpeechModel: "bulbul:v3",
  textToSpeechSpeaker: "shubh",
  textToSpeechPace: 1.05,
};

const configurationFilePath = path.join(__dirname, "..", "config.json");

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
  refreshTrayMenu();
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
async function streamClaudeResponse({ labeledImages, userPrompt, abortSignal }) {
  const currentUserContentBlocks = [];
  for (const labeledImage of labeledImages) {
    currentUserContentBlocks.push({
      type: "image",
      source: { type: "base64", media_type: "image/jpeg", data: labeledImage.base64JPEG },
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
    thinking: { type: "adaptive" },
    output_config: { effort: configuration.effort },
    messages,
  };

  const response = await fetch(`${configuration.workerBaseURL}/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(requestBody),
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
async function fetchSarvamSpeechAudio(text, languageCode) {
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
    signal: AbortSignal.timeout(30000),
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
      base64JPEG: matchingSource.thumbnail.toJPEG(80).toString("base64"),
      label: `${screenLabel} (image dimensions: ${screenshotSize.width}x${screenshotSize.height} pixels)`,
      isCursorScreen,
      displayBounds: display.bounds,
      screenshotWidthInPixels: screenshotSize.width,
      screenshotHeightInPixels: screenshotSize.height,
    });
  });

  if (capturedScreens.length === 0) throw new Error("Failed to capture any screen");
  return capturedScreens;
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
function speakWithWindowsVoice(text) {
  return new Promise((resolve) => {
    isTextToSpeechPlaying = true;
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
    speechProcess.on("exit", () => {
      if (windowsSpeechProcess === speechProcess) {
        windowsSpeechProcess = null;
        isTextToSpeechPlaying = false;
      }
      resolve();
    });
    speechProcess.on("error", () => resolve());
  });
}

/**
 * Speaks a reply with Sarvam. Long replies are split into several requests:
 * the first chunk starts playing as soon as it arrives while later chunks are
 * fetched and queued behind it. Falls back to the Windows voice if Sarvam
 * fails before any audio played.
 */
async function speakResponse(text, responseAbortSignal) {
  const languageCode = tamilScriptPattern.test(text) ? "ta-IN" : "en-IN";
  const textChunks = splitTextForTextToSpeech(text);
  let hasStartedPlayback = false;

  try {
    for (const textChunk of textChunks) {
      const audioChunks = await fetchSarvamSpeechAudio(textChunk, languageCode);
      if (responseAbortSignal.aborted) return;
      for (const audioBytes of audioChunks) {
        isTextToSpeechPlaying = true;
        sendToAudioEngine(hasStartedPlayback ? "tts-enqueue" : "tts-play", { audioBytes, mimeType: "audio/mpeg" });
        hasStartedPlayback = true;
      }
    }
    // voiceState flips to "responding" when the audio window reports playback.
  } catch (error) {
    console.warn("⚠️ Sarvam text-to-speech error:", error.message);
    if (responseAbortSignal.aborted) return;
    if (!hasStartedPlayback) {
      setVoiceState("responding");
      await speakWithWindowsVoice(text);
      return;
    }
  } finally {
    if (hasStartedPlayback && !responseAbortSignal.aborted) sendToAudioEngine("tts-input-complete");
  }
}

// MARK: - Push To Talk

function handlePushToTalkPressed() {
  pushToTalkSessionCounter += 1;
  const sessionId = pushToTalkSessionCounter;

  currentResponseAbortController?.abort();
  currentResponseAbortController = null;
  stopAllSpeech();
  activePointingAnimation = null;
  statusBubbleText = "";

  showOverlays();
  setVoiceState("listening");
  latestAudioLevel = 0;

  sendToAudioEngine("recording-start", { sessionId });
}

async function handlePushToTalkReleased() {
  if (voiceState !== "listening") return;
  const sessionId = pushToTalkSessionCounter;
  setVoiceState("processing");

  const finishedRecording = await new Promise((resolve) => {
    resolvePendingRecording = resolve;
    sendToAudioEngine("recording-finish", { sessionId });
    // Hard ceiling in case the audio window never answers.
    setTimeout(() => resolve(null), 5000);
  });
  resolvePendingRecording = null;
  if (sessionId !== pushToTalkSessionCounter || isAppQuitting) return;

  // Ignore accidental taps: nothing worth transcribing.
  if (!finishedRecording || finishedRecording.recordedSeconds < 0.4) {
    setVoiceState("idle");
    scheduleTransientHideIfNeeded();
    return;
  }

  let transcript = "";
  try {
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
  let isShortcutActive = false;

  const isControlKey = (keycode) => keycode === UiohookKey.Ctrl || keycode === UiohookKey.CtrlRight;
  const isAltKey = (keycode) => keycode === UiohookKey.Alt || keycode === UiohookKey.AltRight;

  uIOhook.on("keydown", (event) => {
    if (isControlKey(event.keycode)) {
      isControlHeld = true;
    } else if (isAltKey(event.keycode)) {
      isAltHeld = true;
    } else {
      if (isShortcutActive) {
        isShortcutActive = false;
        handlePushToTalkCancelled();
      }
      return;
    }
    if (isControlHeld && isAltHeld && !isShortcutActive) {
      isShortcutActive = true;
      handlePushToTalkPressed();
    }
  });

  uIOhook.on("keyup", (event) => {
    if (isControlKey(event.keycode)) isControlHeld = false;
    else if (isAltKey(event.keycode)) isAltHeld = false;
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
  currentResponseAbortController?.abort();
  stopAllSpeech();
  const responseAbortController = new AbortController();
  currentResponseAbortController = responseAbortController;

  showOverlays();
  setVoiceState("processing");

  try {
    const screenCaptures = await captureAllScreensAsJPEG();
    if (responseAbortController.signal.aborted) return;

    const { responseText, stopReason } = await streamClaudeResponse({
      labeledImages: screenCaptures,
      userPrompt: transcript,
      abortSignal: responseAbortController.signal,
    });
    if (responseAbortController.signal.aborted) return;

    if (stopReason === "refusal") {
      setVoiceState("responding");
      await speakWithWindowsVoice("sorry, i can't help with that one.");
      return;
    }

    const parseResult = parsePointingCoordinates(responseText);
    const spokenText = parseResult.spokenText;

    // Pick the capture Claude referenced (screenN), else the cursor screen.
    const targetScreenCapture =
      parseResult.screenNumber && parseResult.screenNumber >= 1 && parseResult.screenNumber <= screenCaptures.length
        ? screenCaptures[parseResult.screenNumber - 1]
        : screenCaptures.find((capture) => capture.isCursorScreen);

    if (parseResult.coordinate && targetScreenCapture) {
      // Claude's coordinates are screenshot pixels (top-left origin). Scale to
      // the display's DIP bounds, then offset into global screen coordinates.
      const screenshotWidth = targetScreenCapture.screenshotWidthInPixels;
      const screenshotHeight = targetScreenCapture.screenshotHeightInPixels;
      const displayBounds = targetScreenCapture.displayBounds;
      const clampedX = Math.max(0, Math.min(parseResult.coordinate.x, screenshotWidth));
      const clampedY = Math.max(0, Math.min(parseResult.coordinate.y, screenshotHeight));
      const globalTargetPoint = {
        x: displayBounds.x + clampedX * (displayBounds.width / screenshotWidth),
        y: displayBounds.y + clampedY * (displayBounds.height / screenshotHeight),
      };
      startPointingAnimation(globalTargetPoint, parseResult.elementLabel);
      console.log(`🎯 Pointing at "${parseResult.elementLabel || "element"}"`, globalTargetPoint);
    }

    conversationHistory.push({ userTranscript: transcript, assistantResponse: spokenText });
    if (conversationHistory.length > 10) {
      conversationHistory = conversationHistory.slice(-10);
    }

    console.log(`🤖 Saras: ${spokenText}`);
    if (spokenText.trim()) {
      await speakResponse(spokenText, responseAbortController.signal);
    }
  } catch (error) {
    if (responseAbortController.signal.aborted) return;
    console.warn("⚠️ Companion response error:", error.message);
    showStatusBubble(`couldn't reach claude: ${error.message.slice(0, 140)}`);
    setVoiceState("responding");
    await speakWithWindowsVoice("something went wrong reaching claude. check that the worker is running.");
  } finally {
    if (currentResponseAbortController === responseAbortController) {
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

  ipcMain.on("recording-complete", (_event, { sessionId, wavBytes, recordedSeconds }) => {
    if (sessionId === pushToTalkSessionCounter && resolvePendingRecording) {
      resolvePendingRecording({ wavBytes, recordedSeconds });
    }
  });

  ipcMain.on("recording-error", (_event, { sessionId, message }) => {
    console.warn("⚠️ Recording error:", message);
    if (sessionId === pushToTalkSessionCounter) {
      showStatusBubble(`recording error: ${String(message).slice(0, 120)}`);
    }
  });

  ipcMain.on("tts-started", () => {
    isTextToSpeechPlaying = true;
    if (voiceState === "processing" || voiceState === "idle") setVoiceState("responding");
  });

  ipcMain.on("tts-ended", () => {
    isTextToSpeechPlaying = false;
    // "processing" covers playback that failed before it ever started.
    if (voiceState === "responding" || voiceState === "processing") setVoiceState("idle");
    scheduleTransientHideIfNeeded();
  });

  ipcMain.on("ask-typed-question", (_event, question) => {
    askByTypingWindow?.hide();
    const trimmedQuestion = String(question || "").trim();
    if (!trimmedQuestion) return;
    // Give the ask window a moment to disappear before the screenshot.
    setTimeout(() => sendTranscriptToClaudeWithScreenshot(trimmedQuestion), 150);
  });

  ipcMain.on("ask-window-close", () => askByTypingWindow?.hide());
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
    createAudioEngineWindow();
    createOverlayWindows();

    tray = new Tray(createTrayIconImage());
    tray.on("click", () => tray.popUpContextMenu());
    refreshTrayMenu();

    if (configuration.showSarasAlways) showOverlays();

    screen.on("display-added", createOverlayWindows);
    screen.on("display-removed", createOverlayWindows);
    screen.on("display-metrics-changed", createOverlayWindows);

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

    clearInterval(buddyAnimationInterval);
    clearTimeout(transientHideTimer);
    clearTimeout(statusBubbleClearTimer);
    screen.removeListener("display-added", createOverlayWindows);
    screen.removeListener("display-removed", createOverlayWindows);
    screen.removeListener("display-metrics-changed", createOverlayWindows);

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
