# Saras

Saras is an AI buddy for Windows. A black triangle sits next to your cursor; you ask it a question and it looks at your screen, talks back, points at things, and works through maths on a visual board.

Saras talks to Claude through a small Cloudflare Worker (`worker/`). The Worker holds the API keys, so none are stored in the app.

## How it works

1. Hold **Ctrl + Alt** and talk in Hindi, English, or a mix. The buddy shows a live waveform on the left edge while it records. Hover over the edge tab, then click **Dictate** to start a voice question. Click again to send it or press **Esc** to cancel.
2. Let go. While you talk, your voice streams to Sarvam's live speech-to-text (`saaras:v4`, codemix mode), so the transcript is ready right away. Hindi words come back in Devanagari and English words in English. If the live connection fails, Saras uploads the recording instead.
3. For a regular question, every display is captured once. For an area question, Saras captures only the selected display after you confirm. Saras's own protected windows are left out of captures.
4. The screenshots and your words go to Claude through the Worker's `/chat` route. Claude replies in the same language mix you used.
5. Saras speaks the reply with Sarvam text-to-speech (`bulbul:v3`). If Sarvam fails, it falls back to the built-in Windows voice.
6. If Claude adds `[POINT:x,y:label]` to its reply, the buddy flies to that spot and shows the label. This works across monitors.
7. For maths and step-by-step working, Claude also writes board steps. They show up on the **visual board** one at a time, as Saras says the matching sentence (see below).

Saras only looks at your screen when you ask a question. It doesn't record or watch in the background. Area selection captures only after you confirm with **Done** or **Enter**.

The tray icon has: **Ask by typing…** (works with no mic), **Ask about an area…**, a Show Saras toggle, a Show captions toggle, **Open chat window**, a **Show board** toggle, **Play board demo**, a model picker (Opus 5.5 or Sonnet 5.5), Clear conversation, and Quit. Live captions follow speech, including Hindi and English replies.

## Live captions and stopping

Use **Show captions** in the tray to turn the caption bubble on or off. It is enabled by default, reveals reply text as Saras speaks, and fades away shortly after speech ends. Drag the bubble to move it and resize it from its edges; its position, size, and on/off preference are saved in Saras's Electron `userData` folder (`captions.json`), separate from `config.json`.

Hover the caption and click the expand icon (or choose **Open chat window** in the tray) to turn it into a proper chat window. It shows the conversation so far, whether Saras is listening, thinking or speaking, and a box to type follow-up questions (Enter sends, Shift + Enter adds a line). Holding **Ctrl + Alt** still works while the window is open, and pressing it mid-answer stops Saras and starts listening again. An interrupted answer keeps the part you already heard, marked as stopped. Click the collapse icon or press **Esc** to go back to the see-through caption. Each mode remembers its own size and position.

Press **Esc** while Saras is thinking or speaking to stop the current reply, voice, and pointing. Esc is also used to cancel an active area selection; outside those states, Saras does not register it. When the board pops up it takes focus, so once Saras has stopped talking, **Esc** closes the board too.

## Draw while you ask

Hold **Ctrl + Alt**, then tap **D** to turn on drawing for that question. Keep holding **Ctrl + Alt** as you draw and speak. When you let go, Saras sends your screenshot plus a copy with your red marks, so "this" and "here" mean what you circled. Your marks stay up during the answer and clear a few seconds after it ends. Once drawing is on, mouse clicks go to the drawing until you release the keys.

For a sharper, cropped question, **Ask about an area…** (**Ctrl + Alt + Shift + S**) still works as before.

## Visual board

A teacher writes the working on the board and talks over it. Saras does the same, so maths is never read out as "x cubed minus x squared…".

- **Speech and board are separate.** The voice explains the idea in Hindi or English. The working appears as clean maths (KaTeX) on a small board window. Each step is revealed when Saras starts the sentence about it.
- **Captions show the formula.** While a maths step is being explained, the caption bubble shows that step rendered as a formula above the spoken words.
- **Diagrams, animations and 3D.** When a picture explains better, Claude adds a card to the board. It can be an animated force diagram (a plane taking off, a ball thrown up, a block on a slope), a graph that draws itself, or a labelled diagram. With **3D diagrams** turned on in the tray (`useVisual3D`), it can also be a 3D model you can drag to rotate (a cone inside a cylinder, vectors, a molecule). 3D is off by default because those cards take longer to write, which delays the first spoken word. The animation changes phase as Saras speaks, so "now lift increases" happens on screen as you hear it.
- **Screen marks.** Claude can circle, arrow, box or underline things on your real screen (orange-red marks) as it talks about them. They fade after about 9 seconds.

The board is movable, resizable and hidden from screenshots. Close it with **×**, or click it and press **Esc**. Its position, size and the **Show board** preference are saved in Saras's `userData` folder (`board.json`). A new board starts with each new problem. **Clear conversation** also clears the board.

**Play diagram demo** (tray) plays a scripted "how does a plane take off" answer: an animated plane with thrust, drag, lift and weight that changes as Saras talks.

**Play board demo** (tray) streams a scripted answer to ∫ (x³ − x² + x − 1)/(x − 1) dx through the same pipeline. It needs no Claude key; without a Sarvam key it falls back to the Windows voice.

### How Claude's reply is structured

Claude writes tags in between its spoken sentences. Each one is placed right before the sentence that explains it (`src/visuals/replyParser.js`):

| Tag | Shows |
|---|---|
| `[BOARD:title]` | Starts a fresh board with that title |
| `[STEP]latex[/STEP]` | One line of maths, rendered with KaTeX |
| `[NOTE]text[/NOTE]` | One line of plain text on the board |
| `[VISUAL:title]html[/VISUAL]` | A sandboxed card: canvas/SVG, the `Saras` drawing helpers, or three.js for 3D |
| `[SCENE]json[/SCENE]` | One command for the built-in 3D scene engine (only with `useVisual3D`): add a part, highlight, move the camera angle, explode. Each part appears as soon as its command finishes streaming, and follow-ups edit the same model. Claude writes data, never code. |
| `[SCENE]{"op":"animate",...}[/SCENE]` | Motion for any part or group: move, rotate (about a pivot), scale, once or looping (back and forth or round and round), optional camera follow. Shapes `flame` and `smoke` add exhaust and a smoke trail. A Replay button appears under the scene. |
| `[CUE]` or `[CUE:name]` | Moves the newest card to its next animation phase as that sentence is spoken |
| `[MARK:circle,x,y,r:label]`, `[MARK:arrow,x1,y1,x2,y2:label]`, `[MARK:box,x,y,w,h:label]`, `[MARK:underline,x1,y1,x2,y2:label]` | A mark on the real screen (screenshot coordinates, `:screenN` as for pointing) |

Tags are never spoken. While a tag is still streaming in, speech waits until it closes.

### What cards can use

Cards can only use libraries bundled with the app. There is no internet:

- **`Saras` drawing helpers** (`src/visuals/cardlib/saras-draw.js`): a HiDPI canvas (`Saras.stage`), an animation loop with a replay button (`Saras.animate`), force arrows, a plane, car, ball, block, ground, axes and function plots, and `Saras.onCue` for speech cues.
- **three.js 0.160** for 3D (only when `useVisual3D` is on; otherwise the card protocol refuses to serve it), imported as `import * as THREE from "three"`, with add-ons such as `OrbitControls` from `three/addons/...`.
- **KaTeX** for formulas.

Card errors are printed in the `npm start` terminal as `🖼️ Board error: ...`.

### Visual card sandbox

Cards are written by the model, so they get no privileges:

- They are served from a private `saras-card://` protocol with a strict Content-Security-Policy. Inline script and style are allowed, and so is the bundled KaTeX. Network (`connect-src 'none'`), external resources, frames and forms are blocked.
- They're framed with `sandbox="allow-scripts"` (no same-origin), so a card can't read the board page, the preload bridge or storage, and can't open popups.
- The board window is sandboxed with no Node. It denies new windows and cancels frame navigation to anything outside `file:`/`saras-card:`.

## Ask about a screen area

Choose **Ask about an area…** from the tray or press **Ctrl + Alt + Shift + S**. Drag a box on one display, then confirm with **Done** or **Enter**. The selection is clipped to the display where the drag started, including when you drag across a monitor boundary. The crop is captured at that display's native pixel resolution; a downscaled image of the same display is included for context. The crop is held for your next voice or typed question. Click the **Area attached** chip to discard it; press **Esc** or right-click to cancel.

### Annotate

In the area overlay, choose the pen, highlighter, circle, or arrow from the toolbar. Marks are red by default, with yellow and blue available. If you draw a selection box too, it defines the crop; otherwise Saras uses the bounds of your marks plus about 40 pixels of padding. Choose **Done** or press **Enter**, then ask by voice or typing. Saras sends both a clean crop and a marked copy, so it can read what is underneath your marks. Use **Ctrl + Z** to undo, **Clear** to remove the marks and selection, and **Esc** to cancel and discard them.

## Try the native Windows app

On Windows with Node.js installed, run:

```powershell
npm ci
npm run demo:desktop
```

This opens the actual Saras desktop app and plays a narrated flight demonstration on the native board. No Worker, API keys, or `.env` file are required for this example. For live questions about your own screen, follow the Windows setup below and run `npm start`.

## Run it

From the repository root, no keys or `.env` file are needed to start the demos and screen sharing. For live questions, copy the example and add your own keys:

```sh
cp .env.example .env
# Add ANTHROPIC_API_KEY and SARVAM_API_KEY to .env, then:
docker compose up
```

Open **http://localhost:8080**. Without an Anthropic key, live questions show **key not set**; without a Sarvam key, voice shows **Sarvam key not set** and you can type instead. The bundled demos play without keys.

Live Vercel app: `<VERCEL_URL>`

### Deploy the web version to Vercel

Import this repository as a Vercel project with the repository root as the project root. Set `ANTHROPIC_API_KEY`, `SARVAM_API_KEY`, `SARAS_MODEL` (for example `claude-sonnet-5-5`), and a private `ACCESS_CODE` in the Vercel project settings. Optionally set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` for a shared 30-per-hour rate limit; without them, Vercel instances use a best-effort in-memory limiter. Deploy with the configured `npm run build:vercel` build command and `dist` output directory from `vercel.json`. The deployed HTTPS URL supports screen sharing and microphone capture.

The Windows desktop app is the full edition: it sees your whole screen and uses **Ctrl + Alt** to talk; it is shown in our demo video.

### Web version: sharing your screen

Open the web app at **http://localhost:8080** and choose **Share screen**. Pick a window, screen, or browser tab (for example, a PDF tab); the live preview appears on the page. Hold **Space** or **Hold to talk** while speaking, then release to send the transcript and a frame from that moment. Typed questions also attach the current frame. Choose **Stop sharing** or stop from the browser's sharing bar at any time.

Screen sharing and frame capture work without API keys. Live answers need `ANTHROPIC_API_KEY`; speech transcription also needs `SARVAM_API_KEY`. Without keys, the prerecorded demos still work, and trying to ask live displays **key not set**. Frames are sent as JPEGs with a 1,568-pixel maximum long edge; an oversized request is reduced and retried once. The Compose port is bound to `127.0.0.1:8080`, so use the localhost URL above: browsers allow `getDisplayMedia` on localhost or HTTPS, but not on a plain HTTP LAN address.

## Setup

**1. Worker keys.** Create `worker/.dev.vars`. It is already gitignored.

```
ANTHROPIC_API_KEY=your_anthropic_key
SARVAM_API_KEY=your_sarvam_key
```

- `ANTHROPIC_API_KEY` is required.
- `SARVAM_API_KEY` (from dashboard.sarvam.ai) powers voice in and out. Without it, use **Ask by typing**, and replies use the Windows voice.

**2. Install once** (this also installs the Worker's dependencies in `worker/`):

```powershell
npm install
```

**3. Run the Worker and the app in two terminals.** The Worker must be running, or Saras can't hear, think or speak:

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
| `useVisual3D` | `false` | Let Claude draw three.js 3D cards on the board. Slower to start talking. Tray: **3D diagrams**. |
| `speechToTextModel` | `saaras:v4` | Sarvam speech-to-text model. |
| `speechToTextMode` | `codemix` | `codemix` keeps English words in English. Other options: `transcribe`, `translit`, `translate`. |
| `speechToTextLanguageCode` | `hi-IN` | Use `unknown` to auto-detect the language. |
| `useLiveTranscription` | `true` | Stream your voice to Sarvam while you hold the keys, so the transcript is ready the moment you let go. If that fails, Saras uploads the recording instead. |
| `textToSpeechModel` | `bulbul:v3` | Sarvam voice model. |
| `textToSpeechSpeaker` | `shubh` | Sarvam voice name. Others include `priya`, `ritu`, `kavitha`, `gokul`, `vijay`. |
| `textToSpeechPace` | `1.05` | Speaking speed, from 0.5 to 2.0. |
| `textToSpeechExplainPace` | `0.9` | Speaking speed once an answer uses the board or a 3D model, so explanations are easier to follow. |
| `boardStepPauseMs` | `700` | Silence before each new board step, so the last line can sink in. `0` turns it off. |

The **Show captions** tray preference is saved separately in `userData/captions.json`; it is not a `config.json` key.

## Tests

```powershell
npm test
```

```powershell
npm run test:board
```

```powershell
npm run test:visuals
```

End-to-end run with the Worker running (puts an integral on screen, circles it with the mouse, asks Claude, speaks, and fills the board):

```powershell
$env:SARAS_TEST_QUESTION = "இந்த integral எப்படி solve பண்றது?"; npm start
```

`npm test` checks the reply parser, including that half-streamed tags are never spoken, and the system prompt options (3D on and off, speak before the board). `npm run test:visuals` checks the animated plane card with speech cues and a three.js 3D card, checks that three.js is refused when 3D is off, and saves screenshots. `npm run test:scenes` builds a model part by part in the real board, edits it, then swaps in a different object. `npm run test:board` opens the real board window, renders the demo, checks the card sandbox (no parent access, no network), and saves `board-smoke.png`.

## Built with

Electron (Node.js + Chromium) and plain JavaScript, with `uiohook-napi` for the global hotkey and KaTeX (bundled, works offline) for maths. Voice by Sarvam AI, answers by Claude.

## Known limits

- **Admin windows:** the global hotkey doesn't work while an app running as administrator has focus. That's a Windows restriction on hooks.
- **Stop with Esc:** Escape may not be captured while an administrator-level app has focus.
- **Hiding from screenshots:** keeping Saras's windows out of screenshots needs Windows 10 version 2004 or later.
- **Recording length:** one push-to-talk question can be up to 29 seconds (Sarvam's limit for instant transcription).
- **Mixed-DPI monitors:** if you mix monitor scaling (for example 100% and 150%), pointing and screen marks can drift a little.
- **Closing the board with Esc:** Esc is only captured globally while Saras is thinking or speaking (it stops the reply). To close the board with Esc afterwards, click the board first, or use **×**.

## License notices

Parts of Saras are derived from MIT-licensed open-source code. The required notice is in `THIRD_PARTY_NOTICES.md`.
