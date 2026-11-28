const { contextBridge, ipcRenderer } = require("electron");

function listen(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld("tutorBridge", {
  close: () => ipcRenderer.send("close-overlay"),
  openWhiteboard: () => ipcRenderer.send("open-whiteboard"),
  closeWhiteboard: () => ipcRenderer.send("close-whiteboard"),
  openSettings: () => ipcRenderer.send("open-settings"),
  closeSettings: () => ipcRenderer.send("close-settings"),
  setMousePassthrough: (ignored) => ipcRenderer.send("set-mouse-passthrough", ignored),
  setWhiteboardMousePassthrough: (ignored) => ipcRenderer.send("set-whiteboard-mouse-passthrough", ignored),
  reportWhiteboardReady: () => ipcRenderer.send("whiteboard-ready"),
  getScreenPermission: () => ipcRenderer.invoke("get-screen-permission"),
  getHotkeyLabel: () => ipcRenderer.invoke("get-hotkey-label"),
  getSettings: () => ipcRenderer.invoke("get-settings"),
  saveSettings: (settings) => ipcRenderer.invoke("save-settings", settings),
  openScreenSettings: () => ipcRenderer.invoke("open-screen-settings"),
  startVoiceSession: (capture) => ipcRenderer.invoke("start-voice-session", capture),
  stopVoiceSession: () => ipcRenderer.send("stop-voice-session"),
  sendPcmAudioChunk: (audio) => ipcRenderer.send("pcm-audio-chunk", audio),
  reportTutorStepFinished: (index) => ipcRenderer.send("board-step-finished", index),
  reportTutorPromptFinished: () => ipcRenderer.send("board-prompt-finished"),
  repeatTutorStep: () => ipcRenderer.send("board-repeat-step"),
  seekTutorStep: (delta) => ipcRenderer.send("board-next-step", delta),
  setTutorSpeed: (slower) => ipcRenderer.send("board-set-speed", slower),
  pauseTutorStep: () => ipcRenderer.send("board-pause-step"),
  resumeTutorStep: () => ipcRenderer.send("board-resume-step"),
  onVoiceState: (callback) => listen("voice-state", callback),
  onVoiceTranscript: (callback) => listen("voice-transcript", callback),
  onVoiceLanguage: (callback) => listen("voice-language", callback),
  onDemoStart: (callback) => listen("demo-start", callback),
  onTutorLesson: (callback) => listen("tutor-lesson", callback),
  onTutorStep: (callback) => listen("tutor-step", callback),
  onTutorPrompt: (callback) => listen("tutor-prompt", callback),
  onTutorPause: (callback) => listen("pause-tutor", callback),
  onTutorResume: (callback) => listen("resume-tutor", callback),
  onPromptPause: (callback) => listen("pause-prompt", callback),
  onPromptResume: (callback) => listen("resume-prompt", callback),
  onScreenCaptured: (callback) => listen("screen-captured", callback),
  onScreenCaptureError: (callback) => listen("screen-capture-error", callback),
});
