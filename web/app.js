"use strict";
const byId = (id) => document.getElementById(id);
const title = byId("title");
const caption = byId("caption");
const steps = byId("steps");
const visual = byId("visual");
const stop = byId("stop");
const status = byId("status");
const record = byId("record");
let playback;
let frame;
let sceneFrame;
let pendingScene;
let cueIndex;
let queuedCues;
let recorder;
let recordingLimit;
let live = { chat: false, voice: false };

async function request(url, options) {
  const response = await fetch(url, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function resetBoard() {
  steps.replaceChildren();
  visual.replaceChildren();
  frame = sceneFrame = null;
  pendingScene = [];
}

function showCard(url, name) {
  const card = document.createElement("iframe");
  card.title = name;
  card.setAttribute("sandbox", "allow-scripts");
  card.src = url;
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
  if (event.type === "visual") showCard(event.url, event.title || "Diagram");
  if (event.type === "scene") revealScene(event.command);
  if (event.type === "cue" && frame) {
    const cue = { type: "saras-cue", index: cueIndex++, name: event.name };
    if (queuedCues) queuedCues.push(cue);
    else frame.contentWindow.postMessage(cue, "*");
  }
}

function narrate(text, signal, clip) {
  const words = (clip?.text || text).trim();
  if (!words) return Promise.resolve();
  caption.lang = clip || /\p{Script=Devanagari}/u.test(words) ? "hi" : /[\u0b80-\u0bff]/u.test(words) ? "ta" : "en";
  caption.textContent = words;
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
      line.lang = caption.lang + "-IN";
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

async function play(load, heading) {
  stopPlayback();
  const current = new AbortController();
  playback = current;
  stop.disabled = false;
  resetBoard();
  title.textContent = heading;
  caption.textContent = "Preparing the board…";
  try {
    const reply = await load(current.signal);
    let offset = 0;
    let clipIndex = 0;
    const narrateThrough = (end) => {
      const text = reply.speakable.slice(offset, end);
      if (!text.trim()) return Promise.resolve();
      return narrate(text, current.signal, reply.narration?.[clipIndex++]);
    };
    for (const event of reply.events) {
      await narrateThrough(event.offset);
      if (current.signal.aborted) return;
      reveal(event);
      offset = event.offset;
    }
    if (!current.signal.aborted) await narrateThrough(reply.speakable.length);
  } catch (error) {
    if (!current.signal.aborted) caption.textContent = error.message;
  } finally {
    if (playback === current) stopPlayback();
  }
}

function ask(question) {
  return play((signal) => request("/api/ask", {
    signal, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question }),
  }), question);
}

for (const button of document.querySelectorAll("[data-demo]")) {
  button.addEventListener("click", () => play((signal) => request("/api/demo?id=" + button.dataset.demo, { signal }), button.textContent));
}
stop.addEventListener("click", stopPlayback);
byId("ask").addEventListener("submit", (event) => {
  event.preventDefault();
  const question = byId("question").value.trim();
  if (live.chat && question) void ask(question);
});

record.addEventListener("click", async () => {
  if (recorder?.state === "recording") { recorder.stop(); return; }
  record.disabled = true;
  let stream;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("The microphone requires localhost or HTTPS.");
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const chunks = [];
    recorder = new MediaRecorder(stream);
    const session = recorder;
    session.addEventListener("dataavailable", ({ data }) => { if (data.size) chunks.push(data); });
    session.addEventListener("stop", async () => {
      clearTimeout(recordingLimit);
      stream.getTracks().forEach((track) => track.stop());
      record.disabled = true;
      record.textContent = "Record question";
      status.textContent = "Transcribing…";
      try {
        const form = new FormData();
        const mime = session.mimeType;
        const extension = mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm";
        form.append("file", new Blob(chunks, { type: mime }), "question." + extension);
        form.append("model", "saaras:v4");
        form.append("mode", "codemix");
        form.append("language_code", "hi-IN");
        const { transcript } = await request("/api/transcribe", { method: "POST", body: form });
        if (!transcript?.trim()) throw new Error("No speech detected.");
        byId("question").value = transcript;
        status.textContent = "Live question ready";
        void ask(transcript);
      } catch (error) { status.textContent = error.message; }
      finally { record.disabled = !live.voice; }
    }, { once: true });
    session.start();
    recordingLimit = setTimeout(() => { if (session.state === "recording") session.stop(); }, 25000);
    record.disabled = false;
    record.textContent = "Send recording";
    status.textContent = "Listening…";
  } catch (error) {
    stream?.getTracks().forEach((track) => track.stop());
    status.textContent = error.message;
    record.disabled = !live.voice;
  }
});

request("/api/status").then((availability) => {
  live = availability;
  byId("question").disabled = byId("send").disabled = !live.chat;
  record.disabled = !live.voice;
  status.textContent = live.voice ? "Live voice ready" : live.chat ? "Microphone key not set" : "Live question key not set. The demos are ready to play.";
}).catch(() => { status.textContent = "Live service unavailable."; });
