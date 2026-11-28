const { app, BrowserWindow, desktopCapturer, globalShortcut, ipcMain, screen, shell, systemPreferences, safeStorage, session } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { SarvamRealtimeSttProvider, OpenAiVisionTutorProvider, SarvamTtsProvider } = require("./providers.cjs");

let overlay;
let whiteboard;
let settingsWindow;
let isVisible = false;
let activeHotkeyLabel = null;
let boardLoaded = false;
let pendingBoardEvents = [];
let appPreferences = { mode: "demo", model: "gpt-4.1-mini" };
let providerSecrets = { sarvamKey: "", openAiKey: "" };
let activeStt = null;
let activeTutor = null;
let pausedTutor = null;
let currentCapture = null;
let conversation = [];
let pendingQuestion = "";
let retryCount = 0;
let nudgeTimer = null;
let closeSilenceTimer = null;
let activePrompt = false;
let lastTutor = null;
let confusionCount = 0;
let awaitingCheckAnswer = false;
let pendingCheckAnswer = false;
let closeAfterPrompt = false;

const cachePath = path.join(app.getPath("temp"), "WisprxTutorCache");
fs.mkdirSync(cachePath, { recursive: true });
app.setPath("cache", cachePath);
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

async function isSecureStorageAvailable() {
  if (typeof safeStorage.isAsyncEncryptionAvailable === "function") return safeStorage.isAsyncEncryptionAvailable();
  return safeStorage.isEncryptionAvailable();
}

async function encryptSecret(value) {
  if (typeof safeStorage.encryptStringAsync === "function") return safeStorage.encryptStringAsync(value);
  return safeStorage.encryptString(value);
}

async function decryptSecret(value) {
  if (typeof safeStorage.decryptStringAsync === "function") return (await safeStorage.decryptStringAsync(value)).result;
  return safeStorage.decryptString(value);
}

function screenPermissionStatus() {
  if (process.platform !== "darwin") return "not-required";
  try {
    return systemPreferences.getMediaAccessStatus("screen");
  } catch {
    return "unknown";
  }
}

function sendBoardEvent(channel, payload) {
  if (!whiteboard || whiteboard.isDestroyed()) return;
  if (!boardLoaded) {
    pendingBoardEvents.push([channel, payload]);
    return;
  }
  whiteboard.webContents.send(channel, payload);
}

async function loadLocalSettings() {
  const userData = app.getPath("userData");
  fs.mkdirSync(userData, { recursive: true });
  try {
    appPreferences = { ...appPreferences, ...JSON.parse(fs.readFileSync(path.join(userData, "preferences.json"), "utf8")) };
  } catch { /* first run */ }
  try {
    const encrypted = JSON.parse(fs.readFileSync(path.join(userData, "provider-secrets.json"), "utf8"));
    if (await isSecureStorageAvailable()) {
      if (encrypted.sarvamKey) providerSecrets.sarvamKey = await decryptSecret(Buffer.from(encrypted.sarvamKey, "base64"));
      if (encrypted.openAiKey) providerSecrets.openAiKey = await decryptSecret(Buffer.from(encrypted.openAiKey, "base64"));
    }
  } catch { /* no stored keys, or OS key storage is unavailable */ }
}

function getSettingsSnapshot() {
  return {
    mode: appPreferences.mode === "live" ? "live" : "demo",
    model: appPreferences.model || "gpt-4.1-mini",
    sarvamKeySet: Boolean(providerSecrets.sarvamKey),
    openAiKeySet: Boolean(providerSecrets.openAiKey),
  };
}

async function saveSettings(data) {
  appPreferences = {
    mode: data.mode === "live" ? "live" : "demo",
    model: typeof data.model === "string" && /^[a-zA-Z0-9._-]{1,80}$/.test(data.model) ? data.model : "gpt-4.1-mini",
  };
  const userData = app.getPath("userData");
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, "preferences.json"), JSON.stringify(appPreferences, null, 2), "utf8");

  const sarvamKey = typeof data.sarvamKey === "string" ? data.sarvamKey.trim() : "";
  const openAiKey = typeof data.openAiKey === "string" ? data.openAiKey.trim() : "";
  if (sarvamKey || openAiKey) {
    if (!(await isSecureStorageAvailable())) throw new Error("OS secure storage is unavailable; keys were not saved.");
    if (sarvamKey) providerSecrets.sarvamKey = sarvamKey;
    if (openAiKey) providerSecrets.openAiKey = openAiKey;
    const encrypted = {};
    if (providerSecrets.sarvamKey) encrypted.sarvamKey = (await encryptSecret(providerSecrets.sarvamKey)).toString("base64");
    if (providerSecrets.openAiKey) encrypted.openAiKey = (await encryptSecret(providerSecrets.openAiKey)).toString("base64");
    fs.writeFileSync(path.join(userData, "provider-secrets.json"), JSON.stringify(encrypted), { encoding: "utf8", mode: 0o600 });
  }
  return getSettingsSnapshot();
}

function createSettingsWindow() {
  if (settingsWindow) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }
  settingsWindow = new BrowserWindow({
    width: 520,
    height: 620,
    minWidth: 460,
    minHeight: 560,
    show: false,
    frame: false,
    resizable: true,
    alwaysOnTop: true,
    backgroundColor: "#14151b",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  if (!app.isPackaged && process.argv.includes("--dev")) settingsWindow.loadURL("http://127.0.0.1:5173/?mode=settings");
  else settingsWindow.loadFile(path.join(__dirname, "../dist/index.html"), { query: { mode: "settings" } });
  settingsWindow.once("ready-to-show", () => settingsWindow?.show());
  settingsWindow.on("closed", () => { settingsWindow = null; });
}

function createOverlay() {
  overlay = new BrowserWindow({
    width: 480,
    height: 270,
    minWidth: 360,
    minHeight: 220,
    maxWidth: 680,
    maxHeight: 420,
    x: Math.max(16, screen.getPrimaryDisplay().workArea.width - 500),
    y: 32,
    show: false,
    frame: false,
    transparent: true,
    resizable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  overlay.setAlwaysOnTop(true, "floating");
  overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  // The renderer opts out of click-through only while the pointer is over its toolbar.
  overlay.setIgnoreMouseEvents(true, { forward: true });

  if (!app.isPackaged && process.argv.includes("--dev")) {
    overlay.loadURL("http://127.0.0.1:5173");
  } else {
    overlay.loadFile(path.join(__dirname, "../dist/index.html"));
  }

  overlay.on("closed", () => {
    overlay = null;
    isVisible = false;
  });
}

function createWhiteboard(focusWindow = true) {
  if (whiteboard) {
    if (focusWindow) {
      whiteboard.show();
      whiteboard.focus();
    } else {
      whiteboard.showInactive();
    }
    whiteboard.setAlwaysOnTop(true, "floating");
    return;
  }

  const display = screen.getPrimaryDisplay();
  whiteboard = new BrowserWindow({
    width: 480,
    height: 600,
    minWidth: 400,
    minHeight: 500,
    x: Math.max(16, display.workArea.width - 520),
    y: 320,
    show: false,
    frame: false,
    transparent: true,
    resizable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  whiteboard.setAlwaysOnTop(true, "floating");
  whiteboard.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  whiteboard.setIgnoreMouseEvents(true, { forward: true });
  if (!app.isPackaged && process.argv.includes("--dev")) {
    whiteboard.loadURL("http://127.0.0.1:5173/?mode=whiteboard");
  } else {
    whiteboard.loadFile(path.join(__dirname, "../dist/index.html"), { query: { mode: "whiteboard" } });
  }
  whiteboard.once("ready-to-show", () => {
    if (focusWindow) whiteboard?.show();
    else whiteboard?.showInactive();
    whiteboard?.setAlwaysOnTop(true, "floating");
  });
  whiteboard.on("closed", () => {
    whiteboard = null;
    boardLoaded = false;
  });
}

function createOfflineDemoLesson() {
  return {
    title: "Find the final velocity",
    topic: "PHYSICS · MOTION",
    language: "en-IN",
    checkQuestion: "If the time doubled and acceleration stayed the same, what would happen to the final velocity?",
    steps: [
      { title: "Start with the equation", line: "v = u + at", narration: "Start with the equation for final velocity: v equals u plus a times t." },
      { title: "Substitute the known values", line: "v = 2 + (3 × 4)", narration: "Initial velocity is two metres per second. Acceleration is three metres per second squared, for four seconds. Substitute those values into the equation." },
      { title: "Calculate the result", line: "v = 14 m/s", narration: "Three times four is twelve. Add the initial two, so the final velocity is fourteen metres per second." },
    ],
  };
}

async function capturePrimaryScreen() {
  const display = screen.getPrimaryDisplay();
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: { width: 1920, height: 1200 },
  });
  const source = sources.find((candidate) => candidate.display_id === String(display.id)) ?? sources[0];
  if (!source || source.thumbnail.isEmpty()) {
    throw new Error("No screen image was returned. Check screen recording permissions and try again.");
  }
  return {
    dataUrl: source.thumbnail.toDataURL(),
    displayName: source.name,
    capturedAt: new Date().toISOString(),
  };
}

async function summon() {
  if (!overlay) return;
  if (isVisible) {
    setVoiceState("idle");
    stopVoiceSession();
    overlay.hide();
    whiteboard?.hide();
    isVisible = false;
    globalShortcut.unregister("Escape");
    return;
  }

  isVisible = true;
  globalShortcut.register("Escape", () => closeOverlay());
  try {
    // Hide our own window during capture so it is not included in the screenshot.
    const capture = await capturePrimaryScreen();
    if (overlay && isVisible) {
      overlay.showInactive();
      overlay.setAlwaysOnTop(true, "floating");
      overlay.webContents.send("screen-captured", capture);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Screen capture failed.";
    if (overlay && isVisible) {
      overlay.showInactive();
      overlay.setAlwaysOnTop(true, "floating");
      overlay.webContents.send("screen-capture-error", {
        message,
        permission: screenPermissionStatus(),
      });
    }
  }
}

function closeOverlay() {
  if (!overlay) return;
  setVoiceState("idle");
  stopVoiceSession();
  overlay.hide();
  whiteboard?.hide();
  isVisible = false;
  globalShortcut.unregister("Escape");
}

function sendVoiceEvent(channel, payload) {
  if (overlay && !overlay.isDestroyed()) overlay.webContents.send(channel, payload);
  sendBoardEvent(channel, payload);
}

function setVoiceState(state, message = "") {
  sendVoiceEvent("voice-state", { state, message });
}

function resetSilenceTimers() {
  clearTimeout(nudgeTimer);
  clearTimeout(closeSilenceTimer);
  nudgeTimer = setTimeout(() => {
    void speakOneLine("Main sun rahi hoon, apna doubt boliye.", "hi-IN");
  }, 5000);
  closeSilenceTimer = setTimeout(() => {
    stopVoiceSession();
    closeOverlay();
    whiteboard?.hide();
  }, 12000);
}

async function withRetries(task, attempts = 3) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try { return await task(); }
    catch (error) {
      lastError = error;
      if (attempt + 1 < attempts) await new Promise((resolve) => setTimeout(resolve, 700 * (2 ** attempt)));
    }
  }
  throw lastError;
}

async function speakOneLine(text, language = "en-IN") {
  activePrompt = true;
  if (!providerSecrets.sarvamKey) {
    sendVoiceEvent("tutor-prompt", { text, audioBase64: null });
    return;
  }
  try {
    setVoiceState("speaking");
    const audioBase64 = await withRetries(() => new SarvamTtsProvider(providerSecrets.sarvamKey).speak(text, language));
    sendVoiceEvent("tutor-prompt", { text, audioBase64 });
  } catch (error) {
    setVoiceState("offline", error instanceof Error ? error.message : "Speech generation failed.");
  }
}

async function playActiveStep() {
  if (!activeTutor || activeTutor.index >= activeTutor.steps.length) return;
  const runId = activeTutor.runId;
  const step = activeTutor.steps[activeTutor.index];
  try {
    setVoiceState("thinking");
    const audioBase64 = await withRetries(() => new SarvamTtsProvider(providerSecrets.sarvamKey).speak(step.narration, activeTutor.language, activeTutor.slower ? 0.78 : 1));
    if (!activeTutor || activeTutor.runId !== runId) return;
    setVoiceState("speaking");
    sendBoardEvent("tutor-step", { index: activeTutor.index, step, audioBase64 });
  } catch (error) {
    setVoiceState("offline", error instanceof Error ? error.message : "Speech generation failed.");
  }
}

async function finishTutorLesson() {
  const finished = activeTutor;
  activeTutor = null;
  if (pausedTutor) {
    activeTutor = pausedTutor;
    pausedTutor = null;
    activeTutor.runId = ++tutorRunId;
    sendBoardEvent("tutor-lesson", activeTutor.lesson);
    await playActiveStep();
    return;
  }
  if (finished?.checkQuestion) {
    awaitingCheckAnswer = true;
    activePrompt = true;
    await speakOneLine(finished.checkQuestion, finished.language);
    return;
  }
  setVoiceState("listening");
  resetSilenceTimers();
}

let tutorRunId = 0;
let ignoredSpeechTimer = null;
let pausedPrompt = false;

function resumeAfterIgnoredSpeech() {
  clearTimeout(ignoredSpeechTimer);
  if (pausedTutor) {
    activeTutor = pausedTutor;
    pausedTutor = null;
    sendBoardEvent("resume-tutor", {});
    setVoiceState("speaking");
  } else if (pausedPrompt) {
    pausedPrompt = false;
    activePrompt = true;
    sendBoardEvent("resume-prompt", {});
    setVoiceState("speaking");
  } else {
    resetSilenceTimers();
  }
}

async function answerTranscript(event) {
  const transcript = typeof event.text === "string" ? event.text.trim() : "";
  const hasWords = /[\p{L}\p{N}]/u.test(transcript);
  const duration = Number.isFinite(event.start_s) && Number.isFinite(event.end_s) ? event.end_s - event.start_s : null;
  if (duration !== null && duration < 0.3) {
    resumeAfterIgnoredSpeech();
    return;
  }
  if (!hasWords) {
    if (pausedTutor || pausedPrompt) resumeAfterIgnoredSpeech();
    else await speakOneLine("Ek baar phir bolenge?", "hi-IN");
    return;
  }
  if (Number.isFinite(event.language_confidence) && event.language_confidence < 0.35) {
    pendingQuestion = transcript;
    await speakOneLine(`Maine suna: “${transcript}”. Sahi hai?`, event.language || "hi-IN");
    return;
  }
  clearTimeout(ignoredSpeechTimer);
  clearTimeout(nudgeTimer);
  clearTimeout(closeSilenceTimer);
  sendVoiceEvent("voice-transcript", { text: transcript, final: true });
  setVoiceState("thinking");
  pausedPrompt = false;

  const question = pendingQuestion ? `${pendingQuestion}\n${transcript}` : transcript;
  const isCheckAnswer = pendingCheckAnswer || awaitingCheckAnswer;
  const modelQuestion = isCheckAnswer
    ? `The previous quick-check question was: “${lastTutor?.checkQuestion || ""}”\nThe student answered: “${question}”\nEvaluate the answer, then give praise if correct or a one-line hint if wrong.`
    : question;
  pendingQuestion = "";
  awaitingCheckAnswer = false;
  pendingCheckAnswer = isCheckAnswer;
  conversation.push({ role: "user", text: question });
  try {
    const result = await withRetries(() => new OpenAiVisionTutorProvider(providerSecrets.openAiKey, appPreferences.model).explain({
      question: modelQuestion,
      screenshot: currentCapture?.dataUrl,
      conversation,
      slower: activeTutor?.slower ?? false,
      confusionCount,
      isCheckAnswer,
    }));
    pendingCheckAnswer = false;
    sendVoiceEvent("voice-language", { language: result.language });
    if (result.intent === "close") {
      closeAfterPrompt = true;
      await speakOneLine(isCheckAnswer ? "Shabash! You got it right. Take care!" : "All right. We can stop here.", result.language);
      return;
    }
    if (isCheckAnswer && result.checkResult === "correct") {
      closeAfterPrompt = true;
      await speakOneLine(result.steps[0]?.narration || "Shabash! That is correct. Take care!", result.language);
      return;
    }
    if (result.intent === "confused") confusionCount += 1;
    else if (result.intent === "explain") confusionCount = 0;

    if (["pause", "repeat", "slower", "back", "skip"].includes(result.intent)) {
      const tutor = pausedTutor || activeTutor || lastTutor;
      if (!tutor) {
        await speakOneLine(result.clarification || "Let us start with the question on your screen.", result.language);
        return;
      }
      pausedTutor = null;
      activeTutor = tutor;
      if (result.intent === "pause") {
        activeTutor = null;
        pausedTutor = tutor;
        await speakOneLine("Paused. Tell me when you are ready to continue.", result.language);
        return;
      }
      if (result.intent === "back") activeTutor.index = Math.max(0, activeTutor.index - 1);
      else if (result.intent === "skip") activeTutor.index = Math.min(activeTutor.steps.length - 1, activeTutor.index + 1);
      else if (result.intent === "slower") activeTutor.slower = true;
      else if (result.intent === "repeat" && activeTutor.index >= activeTutor.steps.length) activeTutor.index = activeTutor.steps.length - 1;
      activeTutor.runId = ++tutorRunId;
      sendBoardEvent("tutor-lesson", activeTutor.lesson);
      await playActiveStep();
      return;
    }
    conversation.push({ role: "assistant", text: result.steps.map((step) => step.narration).join(" ") });
    if (result.clarification) {
      await speakOneLine(result.clarification, result.language);
      return;
    }
    const lesson = {
      title: transcript.slice(0, 80),
      topic: result.language === "hi-IN" ? "HINDI · EXPLANATION" : result.language === "hinglish" ? "HINGLISH · EXPLANATION" : "SCREEN · EXPLANATION",
      language: result.language,
      steps: result.steps,
      checkQuestion: result.checkQuestion,
    };
    activeTutor = { lesson, steps: result.steps, index: 0, language: result.language, checkQuestion: result.checkQuestion, slower: false, runId: ++tutorRunId };
    lastTutor = activeTutor;
    if (result.intent === "language") lastTutor.language = result.language;
    sendBoardEvent("tutor-lesson", lesson);
    await playActiveStep();
  } catch (error) {
    pendingQuestion = question;
    pendingCheckAnswer = isCheckAnswer;
    setVoiceState("offline", "Connection lost. I’ve kept your question and will retry after the next network check.");
    resetSilenceTimers();
    if (pausedTutor) resumeAfterIgnoredSpeech();
  }
}

function startVoiceSession(capture) {
  stopVoiceSession();
  currentCapture = capture;
  conversation = [];
  pendingQuestion = "";
  createWhiteboard(false);
  if (appPreferences.mode !== "live") {
    sendBoardEvent("demo-start", createOfflineDemoLesson());
    setVoiceState("demo", "Offline Demo · no network calls");
    return { mode: "demo" };
  }
  if (!providerSecrets.sarvamKey || !providerSecrets.openAiKey) {
    setVoiceState("offline", "Add both provider keys in Settings to start Live Tutor.");
    return { mode: "live", error: "Add a Sarvam key and an OpenAI key in Settings, then summon again." };
  }

  const connect = async (attempt = 0) => {
    activeStt?.close();
    const client = new SarvamRealtimeSttProvider(providerSecrets.sarvamKey, {
      onPartial: (event) => sendVoiceEvent("voice-transcript", { text: event.text || "", final: false }),
      onSpeechStart: () => {
        clearTimeout(nudgeTimer);
        clearTimeout(closeSilenceTimer);
        if (activeTutor && !pausedTutor) {
          pausedTutor = activeTutor;
          activeTutor = null;
          tutorRunId += 1;
          sendBoardEvent("pause-tutor", {});
          setVoiceState("listening", "Listening to your interruption");
        } else if (activePrompt) {
          pausedPrompt = true;
          sendBoardEvent("pause-prompt", {});
          activePrompt = false;
        }
        clearTimeout(ignoredSpeechTimer);
      },
      onSpeechEnd: () => {
        ignoredSpeechTimer = setTimeout(() => resumeAfterIgnoredSpeech(), 1800);
      },
      onFinal: (event) => { void answerTranscript(event); },
      onError: (event) => {
        if (event.is_fatal) setVoiceState("offline", event.message || "STT connection failed.");
      },
      onClose: (event) => {
        if (activeStt === client && event.code !== 1000 && appPreferences.mode === "live") {
          setVoiceState("offline", "Speech connection closed. Reconnect by summoning again.");
        }
      },
    });
    activeStt = client;
    try {
      await client.connect();
      return true;
    } catch (error) {
      client.close();
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 700 * (2 ** attempt)));
        return connect(attempt + 1);
      }
      throw error;
    }
  };

  return connect().then(() => {
    setVoiceState("listening");
    resetSilenceTimers();
    return { mode: "live" };
  }).catch((error) => {
    setVoiceState("offline", error instanceof Error ? error.message : "Could not connect to speech recognition.");
    return { mode: "live", error: error instanceof Error ? error.message : "Speech connection failed." };
  });
}

function stopVoiceSession() {
  clearTimeout(nudgeTimer);
  clearTimeout(closeSilenceTimer);
  clearTimeout(ignoredSpeechTimer);
  activeStt?.close();
  activeStt = null;
  activeTutor = null;
  pausedTutor = null;
  activePrompt = false;
  pausedPrompt = false;
  lastTutor = null;
  confusionCount = 0;
  awaitingCheckAnswer = false;
  pendingCheckAnswer = false;
  closeAfterPrompt = false;
  tutorRunId += 1;
}

function completeTutorStep(index) {
  if (!activeTutor || index !== activeTutor.index) return;
  activeTutor.index += 1;
  if (activeTutor.index < activeTutor.steps.length) void playActiveStep();
  else void finishTutorLesson();
}

ipcMain.on("set-mouse-passthrough", (_event, ignored) => {
  if (overlay && typeof ignored === "boolean") {
    overlay.setIgnoreMouseEvents(ignored, { forward: true });
  }
});
ipcMain.on("set-whiteboard-mouse-passthrough", (_event, ignored) => {
  if (whiteboard && typeof ignored === "boolean") {
    whiteboard.setIgnoreMouseEvents(ignored, { forward: true });
  }
});
ipcMain.on("close-overlay", closeOverlay);
ipcMain.on("open-whiteboard", () => createWhiteboard(true));
ipcMain.on("whiteboard-ready", () => {
  boardLoaded = true;
  const queued = pendingBoardEvents;
  pendingBoardEvents = [];
  for (const [channel, payload] of queued) whiteboard?.webContents.send(channel, payload);
});
ipcMain.on("close-whiteboard", () => whiteboard?.hide());
ipcMain.on("open-settings", createSettingsWindow);
ipcMain.on("close-settings", () => settingsWindow?.hide());
ipcMain.handle("get-settings", () => getSettingsSnapshot());
ipcMain.handle("save-settings", (_event, data) => saveSettings(data));
ipcMain.handle("start-voice-session", (_event, capture) => startVoiceSession(capture));
ipcMain.on("stop-voice-session", stopVoiceSession);
ipcMain.on("pcm-audio-chunk", (_event, audio) => {
  if (typeof audio === "string" && audio.length <= 24000) activeStt?.sendAudio(audio);
});
ipcMain.on("board-step-finished", (_event, index) => completeTutorStep(index));
ipcMain.on("board-prompt-finished", () => {
  activePrompt = false;
  if (closeAfterPrompt) {
    closeAfterPrompt = false;
    closeOverlay();
    return;
  }
  awaitingCheckAnswer = false;
  setVoiceState("listening");
  resetSilenceTimers();
});
ipcMain.on("board-repeat-step", () => {
  if (!activeTutor) return;
  activeTutor.runId = ++tutorRunId;
  void playActiveStep();
});
ipcMain.on("board-next-step", (_event, delta) => {
  if (!activeTutor || !Number.isInteger(delta)) return;
  activeTutor.index = Math.max(0, Math.min(activeTutor.steps.length - 1, activeTutor.index + delta));
  activeTutor.runId = ++tutorRunId;
  void playActiveStep();
});
ipcMain.on("board-set-speed", (_event, slower) => {
  if (!activeTutor || typeof slower !== "boolean") return;
  activeTutor.slower = slower;
  activeTutor.runId = ++tutorRunId;
  void playActiveStep();
});
ipcMain.on("board-pause-step", () => sendBoardEvent("pause-tutor", {}));
ipcMain.on("board-resume-step", () => sendBoardEvent("resume-tutor", {}));
ipcMain.handle("get-screen-permission", () => screenPermissionStatus());
ipcMain.handle("get-hotkey-label", () => activeHotkeyLabel);
ipcMain.handle("open-screen-settings", async () => {
  if (process.platform !== "darwin") return;
  await shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture");
});

app.whenReady().then(async () => {
  await loadLocalSettings();
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    const isMicrophoneRequest = permission === "media" && details?.mediaTypes?.includes("audio");
    callback(isMicrophoneRequest);
  });
  createOverlay();
  const shortcuts = [
    { accelerator: "CommandOrControl+Shift+Space", label: process.platform === "darwin" ? "⌘ ⇧ Space" : "Ctrl + Shift + Space" },
    { accelerator: "CommandOrControl+Alt+Space", label: process.platform === "darwin" ? "⌘ ⌥ Space" : "Ctrl + Alt + Space" },
    { accelerator: "CommandOrControl+Shift+F12", label: process.platform === "darwin" ? "⌘ ⇧ F12" : "Ctrl + Shift + F12" },
  ];
  for (const shortcut of shortcuts) {
    if (globalShortcut.register(shortcut.accelerator, summon)) {
      activeHotkeyLabel = shortcut.label;
      break;
    }
    console.warn(`Could not register global shortcut: ${shortcut.accelerator}`);
  }
  if (!activeHotkeyLabel) {
    console.error("Could not register either tutor shortcut. Another app may be using both combinations.");
  }
  app.on("activate", () => {
    if (!overlay) createOverlay();
  });
});

app.on("will-quit", () => globalShortcut.unregisterAll());
