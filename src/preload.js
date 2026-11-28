// Narrow, whitelisted bridge between the renderers and the main process.

const { contextBridge, ipcRenderer } = require("electron");

const channelsRenderersMaySend = [
  "audio-level",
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
];

const channelsRenderersMayReceive = [
  "overlay-frame",
  "caption-show",
  "caption-progress",
  "caption-hide",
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
