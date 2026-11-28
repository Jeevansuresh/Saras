# Saras

Saras is an AI buddy for Windows. A blue triangle sits next to your cursor; you ask it a question and it looks at your screen, talks back, and points at things.

Saras talks to Claude through a small Cloudflare Worker (`worker/`). The Worker holds the API keys, so none are stored in the app.

## How it works

1. Hold **Ctrl + Alt** and talk in Tamil, English, or a mix. The buddy shows a waveform while it records.
2. Let go. While you talk, your voice streams to Sarvam's live speech-to-text (`saaras:v4`, codemix mode), so the transcript is ready right away. Tamil words come back in Tamil script and English words in English. If the live connection fails, Saras uploads the recording instead.
3. For a regular question, every display is captured once. For an area question, Saras captures only the selected display after you confirm. Saras's own protected windows are left out of captures.
4. The screenshots and your words go to Claude through the Worker's `/chat` route. Claude replies in the same language mix you used.
5. Saras speaks the reply with Sarvam text-to-speech (`bulbul:v3`). If Sarvam fails, it falls back to the built-in Windows voice.
6. If Claude adds `[POINT:x,y:label]` to its reply, the buddy flies to that spot and shows the label. This works across monitors.

Saras only looks at your screen when you ask a question. It doesn't record or watch in the background. Area selection captures only after you confirm with **Done** or **Enter**.

The tray icon has: **Ask by typing…** (works with no mic), **Ask about an area…**, a Show Saras toggle, a Show captions toggle, a model picker (Opus 5.5 or Sonnet 5.5), Clear conversation, and Quit. Live captions follow speech, including Tamil and English replies.

## Live captions and stopping

Use **Show captions** in the tray to turn the caption bubble on or off. It is enabled by default, reveals reply text as Saras speaks, and fades away shortly after speech ends. Drag the bubble to move it and resize it from its edges; its position, size, and on/off preference are saved in Saras's Electron `userData` folder (`captions.json`), separate from `config.json`.

Press **Esc** while Saras is thinking or speaking to stop the current reply, voice, and pointing. Esc is also used to cancel an active area selection; outside those states, Saras does not register it.

## Ask about a screen area

Choose **Ask about an area…** from the tray or press **Ctrl + Alt + Shift + S**. Drag a box on one display, then confirm with **Done** or **Enter**. The selection is clipped to the display where the drag started, including when you drag across a monitor boundary. The crop is captured at that display's native pixel resolution; a downscaled image of the same display is included for context. The crop is held for your next voice or typed question. Click the **Area attached** chip to discard it; press **Esc** or right-click to cancel.

### Annotate

In the area overlay, choose the pen, highlighter, circle, or arrow from the toolbar. Marks are red by default, with yellow and blue available. If you draw a selection box too, it defines the crop; otherwise Saras uses the bounds of your marks plus about 40 pixels of padding. Choose **Done** or press **Enter**, then ask by voice or typing. Saras sends both a clean crop and a marked copy, so it can read what is underneath your marks. Use **Ctrl + Z** to undo, **Clear** to remove the marks and selection, and **Esc** to cancel and discard them.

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
| `useThinking` | `false` | Let Claude think before answering. Smarter on hard questions, but adds seconds before Saras starts talking. |
| `showSarasAlways` | `true` | If `false`, the buddy only shows up during a conversation. |
| `speechToTextModel` | `saaras:v4` | Sarvam speech-to-text model. |
| `speechToTextMode` | `codemix` | `codemix` keeps English words in English. Other options: `transcribe`, `translit`, `translate`. |
| `speechToTextLanguageCode` | `ta-IN` | Use `unknown` to auto-detect the language. |
| `useLiveTranscription` | `true` | Stream your voice to Sarvam while you hold the keys, so the transcript is ready the moment you let go. If that fails, Saras uploads the recording instead. |
| `textToSpeechModel` | `bulbul:v3` | Sarvam voice model. |
| `textToSpeechSpeaker` | `shubh` | Sarvam voice name. Others include `priya`, `ritu`, `kavitha`, `gokul`, `vijay`. |
| `textToSpeechPace` | `1.05` | Speaking speed, from 0.5 to 2.0. |

The **Show captions** tray preference is saved separately in `userData/captions.json`; it is not a `config.json` key.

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
