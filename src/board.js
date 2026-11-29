// The visual board: maths steps (KaTeX, bundled locally) and sandboxed visual
// cards. The main process decides *when* each item appears (in step with the
// voice); this page only renders what it is sent.

const titleElement = document.getElementById("title");
const stepsElement = document.getElementById("steps");
const cardsElement = document.getElementById("cards");

function renderMath(element, latex) {
  try {
    window.katex.render(latex, element, { displayMode: true, throwOnError: true, strict: "ignore", trust: false });
  } catch {
    // Show the source rather than nothing if Claude wrote invalid LaTeX.
    element.classList.add("error");
    element.textContent = latex;
  }
}

function markCurrent(element) {
  for (const step of stepsElement.querySelectorAll(".step.current")) step.classList.remove("current");
  element.classList.add("current");
  element.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

window.saras.on("board-reset", ({ title } = {}) => {
  titleElement.textContent = title || "Board";
  stepsElement.replaceChildren();
  cardsElement.replaceChildren();
});

window.saras.on("board-step", ({ kind, content } = {}) => {
  const step = document.createElement("li");
  step.className = `step ${kind === "text" ? "text" : "math"}`;
  if (kind === "text") step.textContent = String(content || "");
  else renderMath(step, String(content || ""));
  stepsElement.append(step);
  markCurrent(step);
});

window.saras.on("board-visual", ({ url, title } = {}) => {
  // Only cards served by the sandboxed protocol are ever framed.
  if (typeof url !== "string" || !url.startsWith("saras-card://card/")) return;
  const card = document.createElement("figure");
  card.className = "card";
  if (title) {
    const caption = document.createElement("figcaption");
    caption.className = "card-title";
    caption.textContent = title;
    card.append(caption);
  }
  const frame = document.createElement("iframe");
  // allow-scripts without allow-same-origin: the card runs in an opaque origin
  // and can't reach this page, the preload bridge, storage, or popups.
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.title = title || "Visual";
  frame.src = url;
  frame.sarasCues = [];
  // Cues spoken before the card finished loading are delivered once it loads.
  frame.addEventListener("load", () => frame.sarasCues.forEach((cue) => postCue(frame, cue)));
  card.append(frame);
  cardsElement.append(card);
  card.scrollIntoView({ block: "nearest", behavior: "smooth" });
});

function postCue(frame, cue) {
  // Cards run in an opaque origin, so "*" is the only possible target origin;
  // the message carries nothing but the cue number and name.
  frame.contentWindow?.postMessage({ type: "saras-cue", index: cue.index, name: cue.name }, "*");
}

// A [CUE] in Claude's speech goes to the newest card, numbered from 0 per card.
window.saras.on("board-cue", ({ name } = {}) => {
  const frames = cardsElement.querySelectorAll(".card iframe");
  const frame = frames[frames.length - 1];
  if (!frame) return;
  const cue = { index: frame.sarasCues.length, name: String(name || "") };
  frame.sarasCues.push(cue);
  postCue(frame, cue);
});

// Cards report their content height; fit the frame to it within limits.
window.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.type !== "saras-resize") return;
  const frame = [...cardsElement.querySelectorAll(".card iframe")].find((item) => item.contentWindow === event.source);
  const height = Number(data.height);
  if (frame && Number.isFinite(height)) frame.style.height = `${Math.max(120, Math.min(640, Math.ceil(height)))}px`;
});

function closeBoard() {
  window.saras.send("board-close");
}

document.getElementById("close").addEventListener("click", closeBoard);
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeBoard();
});

// 3D scenes: a fixed engine consumes streamed data; the model never supplies
// executable code. One scene frame lives for the whole session in its own slot
// (board resets don't destroy it), so it can be pre-loaded before the first
// question and reused for every later model without starting again.
const sceneSlot = document.createElement("div");
sceneSlot.id = "scene-slot";
sceneSlot.hidden = true;
cardsElement.after(sceneSlot);
let sceneFrame = null;
let sceneReady = false;
let pendingSceneCommands = [];

function ensureSceneFrame() {
  if (sceneFrame && sceneFrame.isConnected) return;
  sceneReady = false;
  sceneFrame = document.createElement("iframe");
  sceneFrame.setAttribute("sandbox", "allow-scripts");
  sceneFrame.title = "Interactive 3D explanation";
  sceneFrame.style.cssText = "display:block;width:100%;height:430px;border:0;border-radius:12px";
  sceneFrame.src = "saras-card://scene/current";
  sceneSlot.append(sceneFrame);
}

function postScene(command) {
  if (sceneReady) sceneFrame.contentWindow.postMessage({ type: "scene-command", command }, "*");
  else pendingSceneCommands.push(command);
}

window.saras.on("board-prewarm", () => ensureSceneFrame());

window.saras.on("board-reset", () => {
  // Keep the frame; just empty it and tuck it away until the next model.
  sceneSlot.hidden = true;
  pendingSceneCommands = [];
  if (sceneFrame && sceneReady) postScene({ op: "clear" });
});

window.saras.on("board-scene", (command) => {
  ensureSceneFrame();
  sceneSlot.hidden = false;
  postScene(command);
});

window.addEventListener("message", (event) => {
  if (!sceneFrame || event.source !== sceneFrame.contentWindow) return;
  if (event.data?.type === "scene-ready") {
    sceneReady = true;
    const queued = pendingSceneCommands;
    pendingSceneCommands = [];
    for (const command of queued) postScene(command);
  }
});
