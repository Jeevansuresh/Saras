// The caption window has two modes:
//  - compact: a see-through caption that follows Saras's voice;
//  - expanded: an opaque conversation window with the thread so far, live
//    status, and a box to type follow-up questions.
// The main process owns the conversation; this page only renders it.

const caption = document.getElementById("caption");
const captionTextElement = document.getElementById("captionText");
const formulaElement = document.getElementById("formula");
const thread = document.getElementById("thread");
const messagesElement = document.getElementById("messages");
const statusElement = document.getElementById("status");
const statusTextElement = document.getElementById("statusText");
const composer = document.getElementById("composer");
const input = document.getElementById("input");
const sendButton = document.getElementById("send");

const statusLabels = { idle: "Ready", listening: "Listening…", processing: "Thinking…", responding: "Speaking…" };

let captionText = "";
let visibleCharacters = 0;
let formulaLatex = "";
let isExpanded = false;
let voiceState = "idle";
let history = [];
/** The turn in progress: { question, answering } or null. */
let live = null;

// ---------- shared helpers ----------

function renderLatex(element, latex) {
  try {
    window.katex.render(String(latex), element, { displayMode: true, throwOnError: true, strict: "ignore" });
  } catch {
    element.textContent = String(latex);
  }
}

function isNearBottom(element) {
  return element.scrollHeight - element.scrollTop - element.clientHeight < 60;
}

// ---------- compact caption ----------

function renderCompact() {
  captionTextElement.textContent = captionText.slice(0, visibleCharacters);
  caption.scrollTop = caption.scrollHeight;
}

function renderCompactFormula() {
  if (!formulaLatex) {
    formulaElement.hidden = true;
    formulaElement.replaceChildren();
    return;
  }
  renderLatex(formulaElement, formulaLatex);
  formulaElement.hidden = false;
  formulaElement.classList.remove("fresh");
  void formulaElement.offsetWidth; // restart the fade-in
  formulaElement.classList.add("fresh");
}

// ---------- expanded window ----------

function messageElement(role, text, extraClass = "") {
  const item = document.createElement("li");
  item.className = `message ${role} ${extraClass}`.trim();
  item.textContent = text;
  return item;
}

// The thread updates in place: past turns are rebuilt only when the history
// changes, and only newly added messages animate in. (Caption progress ticks
// every ~60 ms, so rebuilding everything would restart the fade constantly.)
const liveQuestionElement = messageElement("user", "");
const liveAnswerElement = document.createElement("li");
liveAnswerElement.className = "message saras live";
const liveFormulaElement = document.createElement("div");
liveFormulaElement.className = "formula";
const liveTextNode = document.createTextNode("");
const typingIndicator = document.createElement("span");
typingIndicator.className = "typing";
typingIndicator.setAttribute("aria-label", "Saras is thinking");
typingIndicator.innerHTML = "<span></span><span></span><span></span>";
const listeningElement = messageElement("user", "Listening…", "stopped");
let renderedHistoryKey = null;
let renderedHistoryNodes = [];
let renderedLiveKey = "";
let renderedFormula = null;

function historyNodes() {
  const items = [];
  for (const entry of history) {
    items.push(messageElement("user", entry.question));
    if (entry.answer) {
      const answer = messageElement("saras", entry.answer);
      if (entry.stopped) {
        const note = document.createElement("span");
        note.className = "stopped-note";
        note.textContent = " — stopped";
        answer.append(note);
      }
      items.push(answer);
    } else {
      items.push(messageElement("saras", entry.stopped ? "Stopped." : "No answer.", "stopped"));
    }
  }
  return items;
}

function animateIn(element) {
  element.classList.remove("enter");
  void element.offsetWidth;
  element.classList.add("enter");
}

function renderThread() {
  if (!isExpanded) return;
  const stickToBottom = isNearBottom(thread);

  const historyKey = JSON.stringify(history);
  if (historyKey !== renderedHistoryKey) {
    const previousCount = renderedHistoryKey === null ? Infinity : renderedHistoryNodes.length;
    renderedHistoryNodes = historyNodes();
    renderedHistoryNodes.forEach((node, index) => { if (index >= previousCount) animateIn(node); });
    renderedHistoryKey = historyKey;
  }

  const tail = [];
  if (live) {
    const liveKey = `${live.question}\u0000${history.length}`;
    if (liveKey !== renderedLiveKey) {
      liveQuestionElement.textContent = live.question;
      animateIn(liveQuestionElement);
      animateIn(liveAnswerElement);
      renderedLiveKey = liveKey;
    }
    if (live.question) tail.push(liveQuestionElement);
    if (formulaLatex !== renderedFormula) {
      if (formulaLatex) renderLatex(liveFormulaElement, formulaLatex);
      renderedFormula = formulaLatex;
    }
    const spoken = captionText.slice(0, visibleCharacters);
    liveTextNode.textContent = spoken;
    const parts = [];
    if (formulaLatex) parts.push(liveFormulaElement);
    parts.push(spoken ? liveTextNode : typingIndicator);
    if (liveAnswerElement.childNodes.length !== parts.length || parts.some((part, i) => liveAnswerElement.childNodes[i] !== part)) {
      liveAnswerElement.replaceChildren(...parts);
    }
    tail.push(liveAnswerElement);
  } else {
    renderedLiveKey = "";
    if (voiceState === "listening") tail.push(listeningElement);
  }

  const wanted = [...renderedHistoryNodes, ...tail];
  if (messagesElement.childNodes.length !== wanted.length || wanted.some((node, i) => messagesElement.childNodes[i] !== node)) {
    messagesElement.replaceChildren(...wanted);
  }
  thread.classList.toggle("has-messages", wanted.length > 0);
  if (stickToBottom) thread.scrollTop = thread.scrollHeight;
}

function renderStatus() {
  statusElement.dataset.state = voiceState;
  statusTextElement.textContent = statusLabels[voiceState] || "Ready";
}

function setExpanded(expanded) {
  isExpanded = expanded;
  document.body.classList.toggle("expanded", expanded);
  if (expanded) {
    renderStatus();
    renderThread();
    thread.scrollTop = thread.scrollHeight;
    input.focus();
  }
}

function autoGrowInput() {
  input.style.height = "auto";
  if (input.value) input.style.height = `${Math.min(120, input.scrollHeight)}px`;
  else input.style.height = "";
  sendButton.disabled = !input.value.trim();
}

composer.addEventListener("submit", (event) => {
  event.preventDefault();
  const question = input.value.trim();
  if (!question) return;
  window.saras.send("ask-typed-question", question);
  input.value = "";
  autoGrowInput();
});
input.addEventListener("input", autoGrowInput);
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    composer.requestSubmit();
  }
});
document.getElementById("expand").addEventListener("click", () => window.saras.send("caption-set-expanded", true));
document.getElementById("collapse").addEventListener("click", () => window.saras.send("caption-set-expanded", false));
window.addEventListener("keydown", (event) => {
  // While Saras talks, the global Esc stops the reply instead (main.js).
  if (event.key === "Escape" && isExpanded) window.saras.send("caption-set-expanded", false);
});
autoGrowInput();

// ---------- messages from the main process ----------

window.saras.on("caption-mode", ({ expanded } = {}) => setExpanded(Boolean(expanded)));

window.saras.on("caption-show", ({ text, visibleCharacters: visible = 0 }) => {
  captionText = String(text || "");
  visibleCharacters = visible;
  if (live) live.answering = true;
  caption.classList.add("visible");
  renderCompact();
  renderThread();
});

window.saras.on("caption-progress", ({ visibleCharacters: visible = 0 }) => {
  visibleCharacters = visible;
  renderCompact();
  renderThread();
});

// The maths step currently being explained, rendered as a formula.
window.saras.on("caption-formula", ({ latex } = {}) => {
  formulaLatex = latex ? String(latex) : "";
  renderCompactFormula();
  renderThread();
});

window.saras.on("caption-hide", () => {
  caption.classList.remove("visible");
  setTimeout(() => {
    if (caption.classList.contains("visible")) return;
    captionText = "";
    visibleCharacters = 0;
    formulaLatex = "";
    renderCompact();
    renderCompactFormula();
    renderThread();
  }, 240);
});

window.saras.on("chat-question", ({ text } = {}) => {
  live = { question: String(text || ""), answering: false };
  captionText = "";
  visibleCharacters = 0;
  formulaLatex = "";
  renderThread();
});

window.saras.on("chat-status", ({ state } = {}) => {
  voiceState = statusLabels[state] ? state : "idle";
  renderStatus();
  renderThread();
});

window.saras.on("chat-history", ({ entries } = {}) => {
  history = Array.isArray(entries) ? entries : [];
  // The finished turn is now part of the history.
  if (voiceState === "idle" || voiceState === "listening") live = null;
  renderThread();
});
