"use strict";
const byId = (id) => document.getElementById(id);
// The board being filled now. Each new question gets its own board below the
// last one, so earlier answers stay in the chat and can be scrolled back to.
let board = document.querySelector("#chat .board");
let title;
let caption;
let steps;
let visual;
let stop;
function bindBoard(section) {
  board = section;
  title = section.querySelector(".board-title");
  caption = section.querySelector(".caption");
  steps = section.querySelector(".steps");
  visual = section.querySelector(".visual");
  stop = section.querySelector(".board-stop");
  stop.addEventListener("click", stopPlayback);
}
bindBoard(board);

// The chat scrolls on its own. It follows new steps like a chat app unless the
// learner has scrolled up to read an earlier answer.
const chat = byId("chat");
let followChat = true;
chat.addEventListener("scroll", () => { followChat = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 120; });
function scrollChatToEnd() {
  if (followChat) chat.scrollTop = chat.scrollHeight;
}
const status = byId("status");
const record = byId("record");
const preview = byId("screen-preview");
const screenFrame = byId("screen-frame");
const markerCanvas = byId("screen-markers");
const screenStatus = byId("screen-status");
let playback;
let frame;
let sceneFrame;
let pendingScene;
let cueIndex;
let queuedCues;
let recorder;
let recordingLimit;
let live = { anthropic: false, sarvam: false, chat: false, voice: false };
let displayStream;
let markerItems = [];
let markerFade;
let holdActive = false;
let spaceHoldActive = false;
let voiceStartPromise;
let releasedFrame = null;
let releaseCapturePromise = null;

async function request(url, options) {
  const response = await fetch(url, options);
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error);
    error.status = response.status;
    throw error;
  }
  return result;
}

async function requestStream(url, options, onProgress) {
  const response = await fetch(url, options);
  if (!response.ok) {
    let detail = {};
    try { detail = await response.json(); } catch {}
    const error = new Error(detail.error || `Request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) return response.json();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let reply;
  const consume = (event) => {
    const data = event.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5).trim();
    if (!data) return;
    const message = JSON.parse(data);
    if (message.progress) onProgress?.(message.progress);
    if (message.reply) reply = message.reply;
    if (message.error) throw new Error(message.error);
  };
  while (true) {
    const { value, done } = await reader.read();
    pending += decoder.decode(value || new Uint8Array(), { stream: !done });
    const events = pending.split(/\r?\n\r?\n/);
    pending = events.pop() || "";
    for (const event of events) consume(event);
    if (done) break;
  }
  if (pending.trim()) consume(pending);
  if (!reply) throw new Error("The answer stream ended before a reply arrived.");
  return reply;
}

function resetBoard() {
  steps.replaceChildren();
  visual.replaceChildren();
  frame = sceneFrame = null;
  pendingScene = [];
}

// Keeps the finished board in the chat and starts a fresh one below it.
function newBoard() {
  if (!board.dataset.used) {
    board.dataset.used = "true";
    resetBoard();
    return;
  }
  stop.remove();
  for (const element of board.querySelectorAll("[id]")) element.removeAttribute("id");
  const next = document.createElement("section");
  next.className = "board";
  next.dataset.used = "true";
  next.setAttribute("aria-label", "Saras board");
  next.innerHTML = '<div class="board-heading"><h2 class="board-title"></h2><button class="board-stop" disabled>Stop</button></div>'
    + '<p class="caption" aria-live="polite"></p><ol class="steps"></ol><div class="visual"></div>';
  board.after(next);
  bindBoard(next);
  resetBoard();
  followChat = true;
  chat.scrollTop = chat.scrollHeight;
  chat.scrollIntoView({ block: "nearest" });
}

// Shows what Saras has said in full colour and the rest of the answer faded,
// so text never disappears and reappears while the answer is spoken.
function setCaption(said, unsaid = "") {
  const saidPart = document.createElement("span");
  saidPart.textContent = said;
  const unsaidPart = document.createElement("span");
  unsaidPart.className = "unsaid";
  unsaidPart.textContent = unsaid;
  caption.replaceChildren(saidPart, unsaidPart);
  scrollChatToEnd();
}

function showCard(url, name, documentHtml = null) {
  const card = document.createElement("iframe");
  card.title = name;
  card.setAttribute("sandbox", "allow-scripts");
  if (documentHtml) card.srcdoc = documentHtml;
  else card.src = url;
  visual.replaceChildren(card);
  sceneFrame = null;
  frame = card;
  cueIndex = 0;
  const pending = [];
  queuedCues = pending;
  card.addEventListener("load", () => {
    if (frame !== card) return;
    for (const cue of pending) card.contentWindow.postMessage(cue, "*");
    queuedCues = null;
  });
}

function revealScene(command) {
  if (!sceneFrame) {
    sceneFrame = document.createElement("iframe");
    sceneFrame.title = "Interactive 3D model";
    sceneFrame.setAttribute("sandbox", "allow-scripts");
    sceneFrame.className = "scene";
    sceneFrame.src = "/scene";
    visual.replaceChildren(sceneFrame);
    pendingScene = [];
    frame = null;
  }
  if (command.op === "begin") title.textContent = command.title;
  const message = { type: "scene-command", command };
  if (pendingScene) pendingScene.push(message);
  else sceneFrame.contentWindow.postMessage(message, "*");
}

window.addEventListener("message", (event) => {
  if (sceneFrame && event.source === sceneFrame.contentWindow && event.data?.type === "scene-ready") {
    for (const message of pendingScene || []) sceneFrame.contentWindow.postMessage(message, "*");
    pendingScene = null;
    return;
  }
  if (event.source !== frame?.contentWindow || event.data?.type !== "saras-resize") return;
  const height = Number(event.data.height);
  if (Number.isFinite(height)) frame.style.height = Math.min(620, Math.max(120, height)) + "px";
});

function reveal(event) {
  if (event.type === "board") title.textContent = event.title || "Saras board";
  if (event.type === "step") {
    const row = document.createElement("li");
    if (event.kind === "math") window.katex.render(event.content, row, { throwOnError: false });
    else row.textContent = event.content;
    steps.append(row);
  }
  if (event.type === "visual") showCard(event.url, event.title || "Diagram", event.document || null);
  if (event.type === "scene") revealScene(event.command);
  if (event.type === "mark") addScreenMarker({ type: "mark", ...event, frameSize: currentFrameSize });
  if (["step", "visual", "scene"].includes(event.type)) scrollChatToEnd();
  if (event.type === "cue" && frame) {
    const cue = { type: "saras-cue", index: cueIndex++, name: event.name };
    if (queuedCues) queuedCues.push(cue);
    else frame.contentWindow.postMessage(cue, "*");
  }
}

let currentFrameSize = null;

function clearScreenMarkers() {
  markerItems = [];
  clearTimeout(markerFade);
  markerCanvas.classList.remove("fading");
  drawScreenMarkers();
}

function addScreenMarker(marker) {
  if (!marker.frameSize || screenFrame.hidden) return;
  markerItems.push(marker);
  markerCanvas.classList.remove("fading");
  clearTimeout(markerFade);
  drawScreenMarkers();
  markerFade = setTimeout(() => markerCanvas.classList.add("fading"), 6500);
}

function drawScreenMarkers() {
  const bounds = screenFrame.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const ratio = window.devicePixelRatio || 1;
  markerCanvas.width = Math.round(bounds.width * ratio);
  markerCanvas.height = Math.round(bounds.height * ratio);
  const context = markerCanvas.getContext("2d");
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, bounds.width, bounds.height);
  const sourceWidth = preview.videoWidth;
  const sourceHeight = preview.videoHeight;
  if (!sourceWidth || !sourceHeight) return;
  const scale = Math.min(bounds.width / sourceWidth, bounds.height / sourceHeight);
  const offsetX = (bounds.width - sourceWidth * scale) / 2;
  const offsetY = (bounds.height - sourceHeight * scale) / 2;
  const point = (x, y) => [offsetX + x * scale, offsetY + y * scale];
  context.strokeStyle = "#ffcc4d";
  context.fillStyle = "#ffcc4d";
  context.lineWidth = 3;
  context.font = "600 14px system-ui";
  context.shadowColor = "#161914";
  context.shadowBlur = 4;
  for (const item of markerItems) {
    const size = item.frameSize || currentFrameSize;
    if (!size?.width || !size?.height) continue;
    const factorX = sourceWidth / size.width;
    const factorY = sourceHeight / size.height;
    if (item.type === "point") {
      const [x, y] = point(item.coordinate.x * factorX, item.coordinate.y * factorY);
      context.beginPath(); context.arc(x, y, 8, 0, Math.PI * 2); context.fill();
      context.beginPath(); context.arc(x, y, 15, 0, Math.PI * 2); context.stroke();
      if (item.label) context.fillText(item.label, x + 13, y - 12);
      continue;
    }
    const [a, b, c, d] = item.numbers;
    const [x1, y1] = point(a * factorX, b * factorY);
    context.beginPath();
    if (item.kind === "circle") context.ellipse(x1, y1, Math.max(2, c * factorX), Math.max(2, c * factorY), 0, 0, Math.PI * 2);
    else if (item.kind === "box") context.rect(x1, y1, c * factorX, d * factorY);
    else {
      const [x2, y2] = point(c * factorX, d * factorY);
      context.moveTo(x1, y1); context.lineTo(x2, y2);
      if (item.kind === "arrow") {
        const angle = Math.atan2(y2 - y1, x2 - x1);
        context.lineTo(x2 - 10 * Math.cos(angle - .45), y2 - 10 * Math.sin(angle - .45));
        context.moveTo(x2, y2); context.lineTo(x2 - 10 * Math.cos(angle + .45), y2 - 10 * Math.sin(angle + .45));
      }
    }
    context.stroke();
    if (item.label) context.fillText(item.label, x1 + 6, y1 - 7);
  }
}

window.addEventListener("resize", drawScreenMarkers);
new ResizeObserver(drawScreenMarkers).observe(screenFrame);
preview.addEventListener("loadedmetadata", drawScreenMarkers);

function stopSharing(message = "Screen sharing stopped.") {
  const stream = displayStream;
  displayStream = null;
  stream?.getTracks().forEach((track) => track.stop());
  preview.srcObject = null;
  screenFrame.hidden = true;
  byId("stop-share").hidden = true;
  byId("share").disabled = false;
  screenStatus.textContent = message;
  clearScreenMarkers();
}

byId("share").addEventListener("click", async () => {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    screenStatus.textContent = "Screen sharing isn’t supported in this browser.";
    return;
  }
  try {
    // This call must stay directly inside the Share screen click handler.
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    displayStream = stream;
    preview.srcObject = stream;
    screenFrame.hidden = false;
    byId("share").disabled = true;
    byId("stop-share").hidden = false;
    screenStatus.textContent = "Sharing is on. Saras captures a frame only when you ask.";
    stream.getVideoTracks()[0]?.addEventListener("ended", () => {
      if (displayStream === stream) stopSharing("Screen sharing ended.");
    }, { once: true });
    await preview.play().catch(() => {});
    drawScreenMarkers();
  } catch (error) {
    screenStatus.textContent = ["NotAllowedError", "AbortError"].includes(error.name)
      ? "Screen sharing was cancelled. Choose Share screen when you’re ready."
      : "Couldn’t start screen sharing. Try again from localhost or HTTPS.";
  }
});
byId("stop-share").addEventListener("click", () => stopSharing());

function encodeCanvas(canvas, quality) {
  return new Promise((resolve, reject) => canvas.toBlob(async (blob) => {
    if (!blob) return reject(new Error("Could not capture the shared screen."));
    const dataUrl = await new Promise((done, fail) => {
      const reader = new FileReader();
      reader.onload = () => done(reader.result);
      reader.onerror = fail;
      reader.readAsDataURL(blob);
    });
    resolve({ base64: String(dataUrl).split(",")[1], width: canvas.width, height: canvas.height, canvas });
  }, "image/jpeg", quality));
}

async function captureFrame(maxEdge = 1568, quality = 0.8) {
  if (!displayStream || !preview.videoWidth || !preview.videoHeight) return null;
  const factor = Math.min(1, maxEdge / Math.max(preview.videoWidth, preview.videoHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(preview.videoWidth * factor));
  canvas.height = Math.max(1, Math.round(preview.videoHeight * factor));
  canvas.getContext("2d").drawImage(preview, 0, 0, canvas.width, canvas.height);
  return encodeCanvas(canvas, quality);
}

async function shrinkFrame(image) {
  const source = image.canvas;
  if (!source) throw new Error("Could not resize the screen frame.");
  const factor = Math.min(1, 1280 / Math.max(source.width, source.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(source.width * factor));
  canvas.height = Math.max(1, Math.round(source.height * factor));
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
  return encodeCanvas(canvas, 0.62);
}

// Asks the server for Sarvam's voice for one part of a live answer.
// Resolves to null on any failure so narrate() falls back to the browser voice.
function fetchSpeech(text, signal) {
  if (!live.sarvam || !text.trim()) return Promise.resolve(null);
  return fetch("/api/speak", {
    method: "POST", signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ text: text.trim() }),
  }).then((response) => (response.ok ? response.json() : null))
    .then((body) => (body?.audio ? { audio: body.audio } : null))
    .catch(() => null);
}

function narrate(text, signal, clip) {
  const words = (clip?.text || text).trim();
  if (!words) return Promise.resolve();
  const lang = (clip?.text && !clip.voiced) || /\p{Script=Devanagari}/u.test(words) ? "hi" : /[\u0b80-\u0bff]/u.test(words) ? "ta" : "en";
  return new Promise((resolve) => {
    const duration = Math.max(850, Math.min(16000, words.length * 58));
    let timer;
    let audio;
    let utterance;
    const finish = () => {
      if (audio) {
        audio.onended = audio.onerror = null;
        audio.pause();
      }
      if (utterance) utterance.onend = utterance.onerror = null;
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    signal.addEventListener("abort", finish, { once: true });
    const silent = new URLSearchParams(location.search).has("silent");
    if (clip && !silent) {
      const useCaptions = () => {
        if (signal.aborted) return;
        clearTimeout(timer);
        timer = setTimeout(finish, duration);
      };
      audio = new Audio(clip.audio);
      audio.onended = finish;
      audio.onerror = useCaptions;
      timer = setTimeout(finish, 25000);
      audio.play().catch(useCaptions);
    } else if (!clip && !silent && "speechSynthesis" in window) {
      const line = new SpeechSynthesisUtterance(words);
      utterance = line;
      line.lang = lang + "-IN";
      line.onend = finish;
      line.onerror = () => { clearTimeout(timer); timer = setTimeout(finish, duration); };
      timer = setTimeout(() => { line.onerror = null; window.speechSynthesis.cancel(); finish(); }, duration + 4000);
      window.speechSynthesis.speak(line);
    } else timer = setTimeout(finish, duration);
  });
}

function stopPlayback() {
  playback?.abort();
  window.speechSynthesis?.cancel();
  playback = null;
  stop.disabled = true;
}

// Splits text into sentence-sized pieces for speech. Returns the end offset of
// each piece between `from` and the end of `text`; with `finished` false, the
// unfinished last sentence is left for later.
function sentenceCuts(text, from, finished) {
  const cuts = [];
  const sentenceEnd = /[.!?।]+["')\]]*\s+|\n+/g;
  sentenceEnd.lastIndex = from;
  let match;
  while ((match = sentenceEnd.exec(text))) {
    const cut = match.index + match[0].length;
    if (cut - (cuts.at(-1) ?? from) >= 40) cuts.push(cut);
  }
  if (finished && text.length > (cuts.at(-1) ?? from)) cuts.push(text.length);
  return cuts;
}

async function play(load, heading) {
  stopPlayback();
  const current = new AbortController();
  const { signal } = current;
  playback = current;
  newBoard();
  stop.disabled = false;
  title.textContent = heading;
  setCaption("", "Preparing the board…");

  // Live answers are spoken while they are still being written, the way the
  // desktop app does it: each finished sentence is sent to Sarvam at once and
  // played in order. The board catches up as the speech reaches each step.
  const live = { text: "", queued: 0, speaking: 0, chain: Promise.resolve(), events: null, revealed: 0, currentFrom: 0 };
  const revealUpTo = (position) => {
    while (live.events && live.revealed < live.events.length && live.events[live.revealed].offset <= position) {
      reveal(live.events[live.revealed++]);
    }
  };
  const speakPiece = (from, to) => {
    const clipPromise = fetchSpeech(live.text.slice(from, to), signal);
    live.chain = live.chain.then(async () => {
      if (signal.aborted) return;
      revealUpTo(from);
      const clip = await clipPromise;
      if (signal.aborted) return;
      live.currentFrom = from;
      live.speaking = to;
      setCaption(live.text.slice(0, to), live.text.slice(to));
      await narrate(live.text.slice(from, to), signal, clip ? { ...clip, voiced: true } : null);
    });
  };
  const onProgress = (text) => {
    if (signal.aborted || !text.startsWith(live.text.slice(0, live.queued))) return;
    live.text = text;
    for (const cut of sentenceCuts(text, live.queued, false)) {
      speakPiece(live.queued, cut);
      live.queued = cut;
    }
    setCaption(text.slice(0, live.speaking), text.slice(live.speaking));
    status.textContent = "Saras is thinking…";
  };

  try {
    const reply = await load(signal, onProgress);
    if (reply.narration) {
      // Recorded demos: play each recorded clip, then reveal the next step.
      let offset = 0;
      let clipIndex = 0;
      const narrateThrough = async (end) => {
        const text = reply.speakable.slice(offset, end);
        if (!text.trim()) return;
        const clip = reply.narration[clipIndex++];
        setCaption((clip?.text || text).trim());
        return narrate(text, signal, clip);
      };
      for (const event of reply.events) {
        await narrateThrough(event.offset);
        if (signal.aborted) return;
        reveal(event);
        offset = event.offset;
      }
      if (!signal.aborted) await narrateThrough(reply.speakable.length);
      return;
    }

    // The full answer is in. Keep what is already queued, and queue the rest,
    // also breaking at each board step so steps appear as they are reached.
    if (!reply.speakable.startsWith(live.text.slice(0, live.queued))) live.queued = 0;
    live.text = reply.speakable;
    live.events = reply.events;
    revealUpTo(live.currentFrom);
    let from = live.queued;
    const stepOffsets = reply.events.map((event) => event.offset).filter((offset) => offset > from);
    for (const cut of sentenceCuts(live.text, from, true)) {
      for (const stepOffset of stepOffsets) {
        if (stepOffset > from && stepOffset < cut) { speakPiece(from, stepOffset); from = stepOffset; }
      }
      speakPiece(from, cut);
      from = cut;
    }
    await live.chain;
    if (signal.aborted) return;
    revealUpTo(Infinity);
    setCaption(live.text);
    if (reply.pointing?.coordinate) addScreenMarker({ type: "point", ...reply.pointing, frameSize: reply.frameSize });
  } catch (error) {
    if (!signal.aborted) {
      caption.textContent = error.message;
      status.textContent = error.message;
    }
  } finally {
    if (playback === current) stopPlayback();
  }
}

function ask(question, image) {
  clearScreenMarkers();
  currentFrameSize = null;
  const send = (signal, frameImage, onProgress) => requestStream("/api/ask", {
    signal,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ question, ...(frameImage ? { image: { base64: frameImage.base64, width: frameImage.width, height: frameImage.height } } : {}) }),
  }, onProgress);
  return play(async (signal, onProgress) => {
    try {
      const reply = await send(signal, image, onProgress);
      currentFrameSize = reply.frameSize || null;
      return reply;
    } catch (error) {
      if (error.status !== 413 || !image) throw error;
      status.textContent = "Resizing the frame and retrying…";
      image = await shrinkFrame(image);
      const reply = await send(signal, image, onProgress);
      currentFrameSize = reply.frameSize || null;
      return reply;
    }
  }, question);
}

for (const button of document.querySelectorAll("[data-demo]")) {
  button.addEventListener("click", () => play((signal) => request("/api/demo?id=" + button.dataset.demo, { signal }), button.textContent));
}
byId("ask").addEventListener("submit", (event) => {
  event.preventDefault();
  const question = byId("question").value.trim();
  if (question) void captureFrame().then((image) => ask(question, image)).catch((error) => { status.textContent = error.message; });
});

async function beginVoiceHold() {
  if (holdActive || recorder?.state === "recording") return;
  if (!live.voice) {
    status.textContent = !live.sarvam ? "Sarvam key not set. Use typing instead." : "key not set: Anthropic is needed for live answers.";
    return;
  }
  holdActive = true;
  releasedFrame = null;
  releaseCapturePromise = null;
  record.classList.add("recording");
  record.textContent = "Listening… release to send";
  status.textContent = "Listening…";
  let stream;
  try {
    voiceStartPromise = (async () => {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("The microphone requires localhost or HTTPS.");
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks = [];
      const session = new MediaRecorder(stream);
      recorder = session;
      session.addEventListener("dataavailable", ({ data }) => { if (data.size) chunks.push(data); });
      session.addEventListener("stop", async () => {
        clearTimeout(recordingLimit);
        stream.getTracks().forEach((track) => track.stop());
        record.classList.remove("recording");
        record.textContent = "Hold to talk";
        status.textContent = "Transcribing…";
        try {
          const form = new FormData();
          // Sarvam accepts "audio/webm" but rejects "audio/webm;codecs=opus".
          const mime = (session.mimeType || "audio/webm").split(";")[0];
          const extension = mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm";
          form.append("file", new Blob(chunks, { type: mime }), "question." + extension);
          form.append("model", "saaras:v4");
          form.append("mode", "codemix");
          form.append("language_code", "hi-IN");
          const { transcript } = await request("/api/transcribe", { method: "POST", body: form });
          if (!transcript?.trim()) throw new Error("No speech detected.");
          byId("question").value = transcript;
          status.textContent = "Sending question…";
          void ask(transcript, session.frame || null);
        } catch (error) { status.textContent = error.message; }
        finally { recorder = null; }
      }, { once: true });
      session.start();
      if (!holdActive) {
        if (releaseCapturePromise) await releaseCapturePromise;
        session.frame = releasedFrame;
        session.stop();
      }
      else recordingLimit = setTimeout(() => { if (holdActive) void endVoiceHold(); }, 25000);
    })();
    await voiceStartPromise;
  } catch (error) {
    stream?.getTracks().forEach((track) => track.stop());
    status.textContent = error.message;
    record.classList.remove("recording");
    record.textContent = "Hold to talk";
    holdActive = false;
  } finally {
    voiceStartPromise = null;
  }
}

async function endVoiceHold() {
  if (!holdActive) return;
  holdActive = false;
  record.classList.remove("recording");
  record.textContent = "Hold to talk";
  clearTimeout(recordingLimit);
  status.textContent = "Capturing frame…";
  releaseCapturePromise = captureFrame().catch(() => null);
  releasedFrame = await releaseCapturePromise;
  if (recorder?.state === "recording") {
    recorder.frame = releasedFrame;
    recorder.stop();
  }
}

record.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || record.disabled) return;
  event.preventDefault();
  record.setPointerCapture(event.pointerId);
  void beginVoiceHold();
});
record.addEventListener("pointerup", (event) => { event.preventDefault(); void endVoiceHold(); });
record.addEventListener("pointercancel", () => { void endVoiceHold(); });
record.addEventListener("lostpointercapture", () => { void endVoiceHold(); });

function isTypingTarget(target) {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
}
window.addEventListener("keydown", (event) => {
  if (event.code !== "Space" || isTypingTarget(event.target)) return;
  event.preventDefault();
  if (!event.repeat) { spaceHoldActive = true; void beginVoiceHold(); }
});
window.addEventListener("keyup", (event) => {
  if (event.code !== "Space" || !spaceHoldActive) return;
  event.preventDefault();
  spaceHoldActive = false;
  void endVoiceHold();
});

request("/api/status").then((availability) => {
  live = availability;
  const gated = availability.accessRequired && !availability.authorized;
  byId("access-gate").hidden = !gated;
  byId("question").disabled = byId("send").disabled = gated;
  record.disabled = !live.voice || gated;
  status.textContent = gated ? "Enter the judge access code to use live questions." : live.voice ? "Live voice ready" : !live.sarvam
    ? "Sarvam key not set; use typing for live questions. Demos and screen sharing are ready."
    : "key not set for live questions; the demos and screen sharing are ready.";
}).catch(() => { status.textContent = "Live service unavailable."; });

byId("access-gate").addEventListener("submit", async (event) => {
  event.preventDefault();
  const message = byId("access-status");
  message.textContent = "Checking access code…";
  try {
    await request("/api/access", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: byId("access-code").value }),
    });
    const availability = await request("/api/status");
    live = availability;
    byId("access-code").value = "";
    byId("access-gate").hidden = true;
    byId("question").disabled = byId("send").disabled = false;
    record.disabled = !live.voice;
    message.textContent = "Access granted.";
    status.textContent = live.voice ? "Live voice ready" : !live.sarvam
      ? "Sarvam key not set; use typing for live questions. Demos and screen sharing are ready."
      : "key not set for live questions; the demos and screen sharing are ready.";
  } catch (error) {
    message.textContent = error.status === 401 ? error.message : "Could not check the code. Try again.";
    byId("access-code").select();
  }
});
