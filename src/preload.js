// Narrow, whitelisted bridge between the renderers and the main process.

const { contextBridge, ipcRenderer } = require("electron");

const channelsRenderersMaySend = [
  "audio-level",
  "dock-dictate",
  "recording-complete",
  "recording-error",
  "tts-started",
  "tts-ended",
  "tts-caption-progress",
  "ask-typed-question",
  "ask-window-close",
  "selection-complete",
  "selection-cancel",
  "annotations-composed",
  "discard-selected-area",
  "board-close",
  "caption-set-expanded",
  "ink-stroke",
  "ink-composed",
];

const channelsRenderersMayReceive = [
  "overlay-frame",
  "caption-show",
  "caption-progress",
  "caption-hide",
  "caption-formula",
  "caption-mode",
  "chat-question",
  "chat-status",
  "chat-history",
  "board-reset",
  "board-step",
  "board-visual",
  "board-cue",
  "board-scene",
  "board-prewarm",
  "ink-mode",
  "ink-clear",
  "ink-compose",
  "selection-set-active",
  "compose-annotations",
  "selection-confirm",
  "selection-undo",
  "recording-start",
  "recording-finish",
  "recording-cancel",
  "tts-play",
  "tts-enqueue",
  "tts-input-complete",
  "tts-stop",
  "ask-window-opened",
];

contextBridge.exposeInMainWorld("saras", {
  send(channel, payload) {
    if (channelsRenderersMaySend.includes(channel)) ipcRenderer.send(channel, payload);
  },
  on(channel, listener) {
    if (channelsRenderersMayReceive.includes(channel)) {
      ipcRenderer.on(channel, (_event, payload) => listener(payload));
    }
  },
});
