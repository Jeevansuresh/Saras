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

function setRecordCopy(label, hint) {
  const labelNode = record.querySelector(".hold-label");
  const hintNode = record.querySelector(".hold-subtitle");
  if (!labelNode || !hintNode) {
    record.textContent = label;
    return;
  }
  labelNode.textContent = label;
  hintNode.textContent = hint;
}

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
    if (message.progress || message.events) onProgress?.(message.progress || "", message.events || []);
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

// ---------- maths and notes, the same way the desktop board draws them ----------
// Ported from src/board.js so live answers look the same in the browser.

const unicodeToLatex = [
  [/½/g, "\\tfrac{1}{2}"], [/⅓/g, "\\tfrac{1}{3}"], [/¼/g, "\\tfrac{1}{4}"], [/∞/g, "\\infty "], [/∫/g, "\\int "],
  [/−/g, "-"], [/×/g, "\\times "], [/·/g, "\\cdot "], [/≤/g, "\\le "], [/≥/g, "\\ge "], [/≠/g, "\\ne "], [/→/g, "\\to "],
  [/⇒/g, "\\Rightarrow "], [/π/g, "\\pi "], [/√/g, "\\sqrt "],
  [/([⁰¹²³⁴⁵⁶⁷⁸⁹]+)/g, (m) => `^{${[...m].map((c) => "⁰¹²³⁴⁵⁶⁷⁸⁹".indexOf(c)).join("")}}`],
  [/([₀₁₂₃₄₅₆₇₈₉]+)/g, (m) => `_{${[...m].map((c) => "₀₁₂₃₄₅₆₇₈₉".indexOf(c)).join("")}}`],
];
const toLatex = (text) => unicodeToLatex.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);

function renderMath(element, latex) {
  try {
    window.katex.render(toLatex(latex), element, { displayMode: true, throwOnError: true, strict: "ignore", trust: false });
  } catch {
    // Show the source rather than nothing if the model wrote invalid LaTeX.
    element.classList.add("error");
    element.textContent = latex;
  }
}

function appendInlineMath(parent, latex) {
  const span = document.createElement("span");
  span.className = "inline-math";
  try {
    window.katex.render(toLatex(latex), span, { displayMode: false, throwOnError: true, strict: "ignore", trust: false });
  } catch {
    span.replaceChildren();
    for (const part of String(latex).split(/(\^\{[^}]*\}|_\{[^}]*\}|\^[^\s{]|_[^\s{])/)) {
      if (!part) continue;
      const match = part.match(/^([\^_])\{?([^}]*)\}?$/);
      if (match) {
        const element = document.createElement(match[1] === "^" ? "sup" : "sub");
        element.textContent = match[2];
        span.append(element);
      } else span.append(document.createTextNode(part));
    }
  }
  parent.append(span);
}

const mathWordPattern = /[\\^_=+\/()∫∞½⅓¼·×≤≥≠→⇒√⁰¹²³⁴⁵⁶⁷⁸⁹₀₁₂₃₄₅₆₇₈₉]|^-?\d+([.,]\d+)?$|^[a-zA-Zα-ωΑ-Ω]$|^d[a-z]$/;

/** A note: $…$ and \( … \) are maths; otherwise maths-looking runs of words are. */
function renderNote(element, text) {
  element.replaceChildren();
  const explicit = /\$([^$]+)\$|\\\((.+?)\\\)/g;
  if (explicit.test(text)) {
    explicit.lastIndex = 0;
    let last = 0;
    for (const match of text.matchAll(explicit)) {
      if (match.index > last) element.append(document.createTextNode(text.slice(last, match.index)));
      appendInlineMath(element, match[1] ?? match[2]);
      last = match.index + match[0].length;
    }
    if (last < text.length) element.append(document.createTextNode(text.slice(last)));
    return;
  }
  if (!/[\\^_=∫∞½⁰¹²³⁴⁵⁶⁷⁸⁹₀₁₂₃₄₅₆₇₈₉]/.test(text)) {
    element.textContent = text;
    return;
  }
  const words = text.split(/(\s+)/);
  let run = [];
  let depth = 0;
  const flush = () => {
    if (!run.length) return;
    const joined = run.join("").trim();
    if (/^[a-zA-Z0-9]$/.test(joined)) element.append(document.createTextNode(run.join("")));
    else appendInlineMath(element, joined);
    run = [];
  };
  for (const word of words) {
    if (/^\s+$/.test(word)) {
      if (run.length) run.push(word);
      else element.append(document.createTextNode(word));
      continue;
    }
    const core = word.replace(/[,:;.]+$/, "");
    const tail = word.slice(core.length);
    if (core && mathWordPattern.test(core)) {
      for (const character of core) depth += character === "(" ? 1 : character === ")" ? -1 : 0;
      if (tail && depth > 0) run.push(word);
      else {
        run.push(core);
        if (tail) { flush(); depth = 0; element.append(document.createTextNode(tail)); }
      }
    } else {
      while (run.length && /^\s+$/.test(run[run.length - 1])) element.append(document.createTextNode(run.pop()));
      flush();
      depth = 0;
      element.append(document.createTextNode(word));
    }
  }
  flush();
}

/** Shrinks an equation that is wider than the board instead of scrolling it. */
function fitToWidth(step) {
  const display = step.querySelector(".katex-display");
  if (!display) return;
  display.style.fontSize = "";
  const available = display.clientWidth;
  const needed = display.scrollWidth;
  if (available > 0 && needed > available + 1) display.style.fontSize = `${Math.max(0.6, (available / needed) * 0.98).toFixed(3)}em`;
}
new ResizeObserver(() => requestAnimationFrame(() => document.querySelectorAll(".steps .step.math").forEach(fitToWidth))).observe(byId("chat"));

// ---------- boards ----------

function resetBoard() {
  steps.replaceChildren();
  // Diagrams sit in their own area with Previous / Next view buttons, and a 3D
  // model gets its own slot below, so a model and its diagrams can share a board.
  visual.innerHTML = '<nav class="visual-navigation" aria-label="Diagram views" hidden><button type="button" class="previous-view">Previous view</button><span aria-live="polite"></span><button type="button" class="next-view">Next view</button></nav><div class="cards"></div><div class="scene-slot" hidden></div>';
  const view = { index: 0 };
  const area = visual;
  board.view = view;
  visual.querySelector(".previous-view").addEventListener("click", () => showVisual(view.index - 1, view, area));
  visual.querySelector(".next-view").addEventListener("click", () => showVisual(view.index + 1, view, area));
  frame = sceneFrame = null;
  pendingScene = [];
}

function showVisual(index, view = board.view, area = visual) {
  const cards = [...area.querySelectorAll(".card")];
  if (!cards[index]) return;
  view.index = index;
  cards.forEach((card, position) => { card.hidden = position !== index; });
  const navigation = area.querySelector(".visual-navigation");
  navigation.hidden = cards.length < 2;
  navigation.querySelector(".previous-view").disabled = index === 0;
  navigation.querySelector(".next-view").disabled = index === cards.length - 1;
  navigation.querySelector("span").textContent = `View ${index + 1} of ${cards.length}`;
}

// Folds a finished answer down to its title and spoken text. "Show board"
// opens it again; × removes it from the chat.
function collapseBoard(section) {
  if (section.classList.contains("collapsed") || section.querySelector(".board-collapse")) return;
  section.classList.add("collapsed");
  const heading = section.querySelector(".board-heading");
  const controls = document.createElement("div");
  controls.className = "board-controls";
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "board-collapse";
  toggle.textContent = "Show board";
  toggle.addEventListener("click", () => {
    const collapsed = section.classList.toggle("collapsed");
    toggle.textContent = collapsed ? "Show board" : "Hide board";
  });
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "board-remove";
  remove.setAttribute("aria-label", "Remove this answer");
  remove.title = "Remove this answer";
  remove.textContent = "×";
  remove.addEventListener("click", () => section.remove());
  controls.append(toggle, remove);
  heading.append(controls);
}

// Keeps the finished board in the chat, folded, and starts a fresh one below it.
function newBoard() {
  if (!board.dataset.used) {
    board.dataset.used = "true";
    resetBoard();
    return;
  }
  stop.remove();
  for (const element of board.querySelectorAll("[id]")) element.removeAttribute("id");
  collapseBoard(board);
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

function postCue(cardFrame, cue) {
  cardFrame.contentWindow?.postMessage({ type: "saras-cue", index: cue.index, name: cue.name }, "*");
}

function showCard(url, name, documentHtml = null) {
  const card = document.createElement("figure");
  card.className = "card";
  if (name) {
    const label = document.createElement("figcaption");
    label.className = "card-title";
    label.textContent = name;
    card.append(label);
  }
  const cardFrame = document.createElement("iframe");
  cardFrame.title = name || "Diagram";
  cardFrame.setAttribute("sandbox", "allow-scripts");
  cardFrame.setAttribute("referrerpolicy", "no-referrer");
  cardFrame.sarasCues = [];
  // Cues spoken before the card finished loading are delivered once it loads.
  cardFrame.addEventListener("load", () => {
    cardFrame.sarasLoaded = true;
    cardFrame.sarasCues.forEach((cue) => postCue(cardFrame, cue));
  });
  if (documentHtml) cardFrame.srcdoc = documentHtml;
  else cardFrame.src = url;
  card.append(cardFrame);
  const cards = visual.querySelector(".cards");
  cards.append(card);
  frame = cardFrame;
  showVisual(cards.children.length - 1);
}

// The newest 3D model, so a follow-up ("now take it apart") changes that model
// instead of starting an empty one.
let lastScene = null;

function revealScene(command) {
  const slot = visual.querySelector(".scene-slot");
  if (!sceneFrame && command.op !== "begin" && lastScene?.frame.isConnected) {
    sceneFrame = lastScene.frame;
    pendingScene = lastScene.ready ? null : pendingScene;
    const earlier = lastScene.board;
    if (earlier.classList.contains("collapsed")) earlier.querySelector(".board-collapse")?.click();
    sceneFrame.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  if (!sceneFrame) {
    sceneFrame = document.createElement("iframe");
    sceneFrame.title = "Interactive 3D model";
    sceneFrame.setAttribute("sandbox", "allow-scripts");
    sceneFrame.className = "scene";
    sceneFrame.src = "/scene";
    slot.replaceChildren(sceneFrame);
    pendingScene = [];
    lastScene = { frame: sceneFrame, board, ready: false };
  }
  if (sceneFrame.parentElement === slot) slot.hidden = false;
  if (command.op === "begin" && command.title) title.textContent = command.title;
  const message = { type: "scene-command", command };
  if (pendingScene) pendingScene.push(message);
  else sceneFrame.contentWindow.postMessage(message, "*");
}

window.addEventListener("message", (event) => {
  if (sceneFrame && event.source === sceneFrame.contentWindow && event.data?.type === "scene-ready") {
    for (const message of pendingScene || []) sceneFrame.contentWindow.postMessage(message, "*");
    pendingScene = null;
    if (lastScene?.frame === sceneFrame) lastScene.ready = true;
    return;
  }
  if (event.data?.type !== "saras-resize") return;
  // Cards report their content height; fit the frame to it within limits.
  const cardFrame = [...document.querySelectorAll(".card iframe")].find((item) => item.contentWindow === event.source);
  const height = Number(event.data.height);
  if (cardFrame && Number.isFinite(height)) cardFrame.style.height = Math.min(640, Math.max(120, Math.ceil(height))) + "px";
});

function reveal(event) {
  if (event.type === "board") title.textContent = event.title || "Saras board";
  if (event.type === "step") {
    const row = document.createElement("li");
    row.className = `step ${event.kind === "text" ? "text" : "math"}`;
    if (event.kind === "text") renderNote(row, String(event.content || ""));
    else renderMath(row, String(event.content || ""));
    for (const current of steps.querySelectorAll(".step.current")) current.classList.remove("current");
    row.classList.add("current");
    steps.append(row);
    if (event.kind !== "text") requestAnimationFrame(() => fitToWidth(row));
  }
  if (event.type === "visual") showCard(event.url, event.title || "", event.document || null);
  if (event.type === "scene") revealScene(event.command);
  if (event.type === "mark") addScreenMarker({ type: "mark", ...event, frameSize: currentFrameSize });
  if (["step", "visual", "scene"].includes(event.type)) scrollChatToEnd();
  // A [CUE] goes to the newest card, numbered from 0 per card.
  if (event.type === "cue" && frame) {
    const cue = { index: frame.sarasCues.length, name: String(event.name || "") };
    frame.sarasCues.push(cue);
    if (frame.sarasLoaded) postCue(frame, cue);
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
  // played in order. Board steps, diagrams and 3D parts stream in too, and
  // each appears when the speech reaches it.
  const speech = { text: "", queued: 0, speaking: 0, chain: Promise.resolve(), events: [], revealed: 0 };
  const revealUpTo = (position) => {
    while (speech.revealed < speech.events.length && speech.events[speech.revealed].offset <= position) {
      reveal(speech.events[speech.revealed++]);
    }
  };
  const speakPiece = (from, to) => {
    const clipPromise = fetchSpeech(speech.text.slice(from, to), signal);
    speech.chain = speech.chain.then(async () => {
      if (signal.aborted) return;
      revealUpTo(from);
      const clip = await clipPromise;
      if (signal.aborted) return;
      speech.speaking = to;
      revealUpTo(from);
      setCaption(speech.text.slice(0, to), speech.text.slice(to));
      await narrate(speech.text.slice(from, to), signal, clip ? { ...clip, voiced: true } : null);
    });
  };
  // Queues finished sentences, also breaking at each board event so a step
  // appears between the sentences around it.
  const queueSpeech = (finished) => {
    for (const cut of sentenceCuts(speech.text, speech.queued, finished)) {
      for (const event of speech.events) {
        if (event.offset > speech.queued && event.offset < cut) { speakPiece(speech.queued, event.offset); speech.queued = event.offset; }
      }
      speakPiece(speech.queued, cut);
      speech.queued = cut;
    }
  };
  const onProgress = (text, events) => {
    if (signal.aborted) return;
    speech.events.push(...events);
    if (text.startsWith(speech.text.slice(0, speech.queued))) {
      speech.text = text;
      queueSpeech(false);
    }
    // Anything at or before the sentence being spoken appears straight away,
    // so a 3D model assembles part by part while Saras talks about it.
    revealUpTo(speech.speaking);
    setCaption(speech.text.slice(0, speech.speaking), speech.text.slice(speech.speaking));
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

    // The full answer is in. Keep what was streamed and queue the rest.
    speech.events = reply.eventsStart === undefined
      ? reply.events
      : speech.events.slice(0, reply.eventsStart).concat(reply.events);
    if (reply.history) rememberExchange(heading, reply.history);
    if (!reply.speakable.startsWith(speech.text.slice(0, speech.queued))) speech.queued = 0;
    speech.text = reply.speakable;
    revealUpTo(speech.speaking);
    queueSpeech(true);
    await speech.chain;
    if (signal.aborted) return;
    revealUpTo(Infinity);
    setCaption(speech.text);
    status.textContent = "";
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

// Recent questions and compact answers, sent with each new question so
// follow-ups ("rotate it", "why that step?") work like in the desktop app.
let conversation = [];
function rememberExchange(question, answer) {
  conversation = [...conversation, { question, answer }].slice(-6);
}

// 3D models take longer to write, so like the desktop tray option they are a
// choice. The choice is remembered on this device.
const threeDToggle = byId("three-d");
try { threeDToggle.checked = localStorage.getItem("saras-3d") === "on"; } catch {}
threeDToggle.addEventListener("change", () => {
  try { localStorage.setItem("saras-3d", threeDToggle.checked ? "on" : "off"); } catch {}
});

function ask(question, image) {
  clearScreenMarkers();
  currentFrameSize = null;
  const send = (signal, frameImage, onProgress) => requestStream("/api/ask", {
    signal,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ question, threeD: threeDToggle.checked, history: conversation, ...(frameImage ? { image: { base64: frameImage.base64, width: frameImage.width, height: frameImage.height } } : {}) }),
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
  button.addEventListener("click", () => {
    for (const option of document.querySelectorAll("[data-demo]")) {
      option.setAttribute("aria-pressed", String(option === button));
    }
    play((signal) => request("/api/demo?id=" + button.dataset.demo, { signal }), button.dataset.label || button.textContent.trim());
  });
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
  // Like the desktop app, starting to talk interrupts the answer being spoken.
  stopPlayback();
  releasedFrame = null;
  releaseCapturePromise = null;
  record.classList.add("recording");
  setRecordCopy("Listening…", "Release to send");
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
        setRecordCopy("Hold to talk", "Release to send");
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
    setRecordCopy("Hold to talk", "Release to send");
    holdActive = false;
  } finally {
    voiceStartPromise = null;
  }
}

async function endVoiceHold() {
  if (!holdActive) return;
  holdActive = false;
  record.classList.remove("recording");
  setRecordCopy("Hold to talk", "Release to send");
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

// Hold Ctrl + Alt to talk, the same keys as the desktop app. Browsers only see
// keys while this page is focused, so it works when the tab is in front.
// Skipped while typing, where Ctrl + Alt can be AltGr for a character.
let chordHoldActive = false;
window.addEventListener("keydown", (event) => {
  if (chordHoldActive || !event.ctrlKey || !event.altKey || !["Control", "Alt", "AltGraph"].includes(event.key)) return;
  if (isTypingTarget(event.target)) return;
  event.preventDefault();
  chordHoldActive = true;
  void beginVoiceHold();
});
window.addEventListener("keyup", (event) => {
  if (!chordHoldActive || !["Control", "Alt", "AltGraph"].includes(event.key)) return;
  chordHoldActive = false;
  void endVoiceHold();
});
window.addEventListener("blur", () => {
  if (!chordHoldActive) return;
  chordHoldActive = false;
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
