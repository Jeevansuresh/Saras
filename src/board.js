// The visual board: maths steps (KaTeX, bundled locally) and sandboxed visual
// cards. The main process decides *when* each item appears (in step with the
// voice); this page only renders what it is sent.

const titleElement = document.getElementById("title");
const stepsElement = document.getElementById("steps");
const cardsElement = document.getElementById("cards");
const visualNavigation = document.createElement("nav");
visualNavigation.className = "visual-navigation";
visualNavigation.setAttribute("aria-label", "Diagram views");
visualNavigation.hidden = true;
const previousVisual = document.createElement("button");
previousVisual.type = "button";
previousVisual.textContent = "Previous view";
const nextVisual = document.createElement("button");
nextVisual.type = "button";
nextVisual.textContent = "Next view";
const visualPosition = document.createElement("span");
visualPosition.setAttribute("aria-live", "polite");
visualNavigation.append(previousVisual, visualPosition, nextVisual);
cardsElement.before(visualNavigation);
let activeVisualIndex = 0;

function showVisual(index) {
  const cards = [...cardsElement.querySelectorAll(".card")];
  if (!cards[index]) return;
  activeVisualIndex = index;
  cards.forEach((card, position) => { card.hidden = position !== index; });
  visualNavigation.hidden = cards.length < 2;
  previousVisual.disabled = index === 0;
  nextVisual.disabled = index === cards.length - 1;
  visualPosition.textContent = `View ${index + 1} of ${cards.length}`;
}
previousVisual.addEventListener("click", () => showVisual(activeVisualIndex - 1));
nextVisual.addEventListener("click", () => showVisual(activeVisualIndex + 1));

function renderMath(element, latex) {
  try {
    window.katex.render(latex, element, { displayMode: true, throwOnError: true, strict: "ignore", trust: false });
  } catch {
    // Show the source rather than nothing if Claude wrote invalid LaTeX.
    element.classList.add("error");
    element.textContent = latex;
  }
}

// ---------- notes: text with maths inside ----------

// Unicode maths Claude often types, mapped to LaTeX so KaTeX can render it.
const unicodeToLatex = [
  [/½/g, "\\tfrac{1}{2}"], [/⅓/g, "\\tfrac{1}{3}"], [/¼/g, "\\tfrac{1}{4}"], [/∞/g, "\\infty "], [/∫/g, "\\int "],
  [/−/g, "-"], [/×/g, "\\times "], [/·/g, "\\cdot "], [/≤/g, "\\le "], [/≥/g, "\\ge "], [/≠/g, "\\ne "], [/→/g, "\\to "],
  [/⇒/g, "\\Rightarrow "], [/π/g, "\\pi "], [/√/g, "\\sqrt "],
  [/([⁰¹²³⁴⁵⁶⁷⁸⁹]+)/g, (m) => `^{${[...m].map((c) => "⁰¹²³⁴⁵⁶⁷⁸⁹".indexOf(c)).join("")}}`],
  [/([₀₁₂₃₄₅₆₇₈₉]+)/g, (m) => `_{${[...m].map((c) => "₀₁₂₃₄₅₆₇₈₉".indexOf(c)).join("")}}`],
];
const toLatex = (text) => unicodeToLatex.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);

function appendInlineMath(parent, latex) {
  const span = document.createElement("span");
  span.className = "inline-math";
  try {
    window.katex.render(toLatex(latex), span, { displayMode: false, throwOnError: true, strict: "ignore", trust: false });
  } catch {
    // Still readable: real superscripts and subscripts instead of ^{ } and _{ }.
    span.innerHTML = "";
    const parts = String(latex).split(/(\^\{[^}]*\}|_\{[^}]*\}|\^[^\s{]|_[^\s{])/);
    for (const part of parts) {
      if (!part) continue;
      const match = part.match(/^([\^_])\{?([^}]*)\}?$/);
      if (match) {
        const el = document.createElement(match[1] === "^" ? "sup" : "sub");
        el.textContent = match[2];
        span.append(el);
      } else span.append(document.createTextNode(part));
    }
  }
  parent.append(span);
}

const mathWordPattern = /[\\^_=+\/()∫∞½⅓¼·×≤≥≠→⇒√⁰¹²³⁴⁵⁶⁷⁸⁹₀₁₂₃₄₅₆₇₈₉]|^-?\d+([.,]\d+)?$|^[a-zA-Zα-ωΑ-Ω]$|^d[a-z]$/;

/** Renders a note: $…$ and \( … \) are maths; without markers, maths-looking
 *  runs of words are found and rendered, everything else stays text. */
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
  // Group consecutive maths-looking words; a trailing comma or colon ends a run
  // unless brackets are still open (as in "B(p, q)").
  const words = text.split(/(\s+)/);
  let run = [];
  let depth = 0;
  const flush = () => {
    if (!run.length) return;
    // Lone single letters or numbers aren't worth rendering as maths on their own.
    const joined = run.join("").trim();
    if (/^[a-zA-Z0-9]$/.test(joined)) element.append(document.createTextNode(run.join("")));
    else appendInlineMath(element, joined);
    run = [];
  };
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (/^\s+$/.test(word)) {
      if (run.length) run.push(word);
      else element.append(document.createTextNode(word));
      continue;
    }
    const core = word.replace(/[,:;.]+$/, "");
    const tail = word.slice(core.length);
    if (core && mathWordPattern.test(core)) {
      for (const ch of core) depth += ch === "(" ? 1 : ch === ")" ? -1 : 0;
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

// ---------- fit wide equations ----------

/** Shrinks an equation that is wider than the board instead of scrolling it. */
function fitToWidth(step) {
  const display = step.querySelector(".katex-display");
  if (!display) return;
  display.style.fontSize = "";
  const available = display.clientWidth;
  const needed = display.scrollWidth;
  if (available > 0 && needed > available + 1) display.style.fontSize = `${Math.max(0.6, (available / needed) * 0.98).toFixed(3)}em`;
}
new ResizeObserver(() => requestAnimationFrame(() => stepsElement.querySelectorAll(".step.math").forEach(fitToWidth))).observe(stepsElement);

function markCurrent(element) {
  for (const step of stepsElement.querySelectorAll(".step.current")) step.classList.remove("current");
  element.classList.add("current");
  element.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

window.saras.on("board-reset", ({ title } = {}) => {
  renderNote(titleElement, title || "Board");
  stepsElement.replaceChildren();
  cardsElement.replaceChildren();
  activeVisualIndex = 0;
  visualNavigation.hidden = true;
});

window.saras.on("board-step", ({ kind, content } = {}) => {
  const step = document.createElement("li");
  step.className = `step ${kind === "text" ? "text" : "math"}`;
  if (kind === "text") renderNote(step, String(content || ""));
  else renderMath(step, String(content || ""));
  stepsElement.append(step);
  if (kind !== "text") requestAnimationFrame(() => fitToWidth(step));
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
  showVisual(cardsElement.children.length - 1);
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
  const card = frame.closest(".card");
  if (!card.hidden) card.scrollIntoView({ block: "nearest", behavior: "smooth" });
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
