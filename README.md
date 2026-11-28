# Saras

Saras is an AI buddy for Windows. A blue triangle sits next to your cursor; you ask it a question and it looks at your screen, talks back, and points at things.

Saras talks to Claude through a small Cloudflare Worker (`worker/`). The Worker holds the API keys, so none are stored in the app.

## How it works

1. Hold **Ctrl + Alt** and talk in Tamil, English, or a mix. The buddy shows a waveform while it records.
2. Let go. The recording goes to Sarvam speech-to-text (`saaras:v4`, codemix mode), which writes Tamil words in Tamil script and English words in English.
3. Every display is captured once. Saras's own windows are left out of the capture.
4. The screenshots and your words go to Claude through the Worker's `/chat` route. Claude replies in the same language mix you used.
5. Saras speaks the reply with Sarvam text-to-speech (`bulbul:v3`). If Sarvam fails, it falls back to the built-in Windows voice.
6. If Claude adds `[POINT:x,y:label]` to its reply, the buddy flies to that spot and shows the label. This works across monitors.

Saras only looks at your screen when you ask a question. It doesn't record or watch in the background.
Press **Esc** while Saras is thinking or speaking to stop the current reply.

The tray icon has: **Ask by typing…** (works with no mic), **Ask about an area…**, a Show Saras toggle, a Show captions toggle, a model picker (Opus 5.5 or Sonnet 5.5), Clear conversation, and Quit. Live captions follow speech, including Tamil and English replies.

To ask about a screen region, choose **Ask about an area…** or press **Ctrl + Alt + Shift + S**, then drag a box on one display and confirm with **Done** or **Enter**. Saras captures that crop at the display's native resolution, adds a downscaled full-screen context image from the same display, and holds both for your next voice or typed question. The selection stays on the display where the drag started; a box crossing a monitor edge is clipped to that display. Click the **Area attached** chip to discard the crop, or press **Esc** or right-click to cancel selection.

### Annotate

In the area overlay, use the toolbar to draw with the pen, highlighter, circle, or arrow, then choose **Done** (or press **Enter**) and ask a question. Saras sends both a clean crop and a marked copy, so it can read what is underneath your marks. Use **Ctrl + Z** to undo, **Clear** to remove all marks, and **Esc** to cancel.

## Setup

**1. Worker keys.** Create `worker/.dev.vars`. It is already gitignored.

```
ANTHROPIC_API_KEY=sk-ant-...
SARVAM_API_KEY=sk_...
```

- `ANTHROPIC_API_KEY` is required.
- `SARVAM_API_KEY` (from dashboard.sarvam.ai) powers voice in and out. Without it, use **Ask by typing**, and replies use the Windows voice.

**2. Run the Worker and the app in two terminals:**

```powershell
npm run worker
```

```powershell
npm start
```

**To deploy the Worker instead:**
1. In `worker/`, run `npx wrangler secret put ...` for each key, then `npx wrangler deploy`.
2. Copy `config.example.json` to `config.json`.
3. Set `workerBaseURL` to your `https://….workers.dev` URL.

## Config (`config.json`, optional)

| Key | Default | Notes |
|---|---|---|
| `workerBaseURL` | `http://127.0.0.1:8787` | You can also set this with the `SARAS_WORKER_URL` environment variable. |
| `model` | `claude-opus-5-5` | Can also be `claude-sonnet-5-5`. You can switch it from the tray. |
| `effort` | `low` | Claude's reasoning effort. Low keeps voice replies fast. |
| `showSarasAlways` | `true` | If `false`, the buddy only shows up during a conversation. |
| `showCaptions` | `true` | Enables the live caption bubble. Saved with its position and size in Saras's user data, so `config.json` is left untouched. |
| `speechToTextModel` | `saaras:v4` | Sarvam speech-to-text model. |
| `speechToTextMode` | `codemix` | `codemix` keeps English words in English. Other options: `transcribe`, `translit`, `translate`. |
| `speechToTextLanguageCode` | `ta-IN` | Use `unknown` to auto-detect the language. |
| `textToSpeechModel` | `bulbul:v3` | Sarvam voice model. |
| `textToSpeechSpeaker` | `shubh` | Sarvam voice name. Others include `priya`, `ritu`, `kavitha`, `gokul`, `vijay`. |
| `textToSpeechPace` | `1.05` | Speaking speed, from 0.5 to 2.0. |

## Built with

Electron (Node.js + Chromium) and plain JavaScript, with `uiohook-napi` for the global hotkey. Voice by Sarvam AI, answers by Claude.

## Known limits

- **Admin windows:** the global hotkey doesn't work while an app running as administrator has focus. That's a Windows restriction on hooks.
- **Stop with Esc:** Escape may not be captured while an administrator-level app has focus.
- **Hiding from screenshots:** keeping Saras's windows out of screenshots needs Windows 10 version 2004 or later.
- **Recording length:** one push-to-talk question can be up to 29 seconds (Sarvam's limit for instant transcription).
- **Mixed-DPI monitors:** if you mix monitor scaling (for example 100% and 150%), pointing can drift a little.

## License notices

Parts of Saras are derived from MIT-licensed open-source code. The required notice is in `THIRD_PARTY_NOTICES.md`.
