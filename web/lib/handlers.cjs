const { createHash, createHmac, timingSafeEqual, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { parseReply, compactReplyForHistory } = require("../../src/visuals/replyParser");
const { parsePointingCoordinates } = require("../../src/pointParsing");
const demoNarration = require("../demo-narration.json");
const additionalDemos = require("../additional-demos.cjs");
const { boardDemoReply, planeDemoReply } = require("../../src/visuals/demoReply");
const { buildSystemPrompt } = require("../../src/systemPrompt");

const ROOT = process.env.VERCEL ? process.cwd() : path.resolve(__dirname, "../..");
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_QUESTION_LENGTH = 4000;
const RATE_LIMIT = 30;
const RATE_WINDOW_SECONDS = 60 * 60;
const demos = { math: boardDemoReply, flight: planeDemoReply, ...additionalDemos };
const cards = new Map();
const localRequests = new Map();
// Vercel's Node cannot load TypeScript, so its build writes a plain JavaScript
// copy of the worker (scripts/build-vercel.cjs). Docker loads the .ts directly.
const compiledWorker = path.join(__dirname, "worker.mjs");
const workerURL = pathToFileURL(require("node:fs").existsSync(compiledWorker) ? compiledWorker : path.join(ROOT, "worker/src/index.ts"));
let warnedLocalLimiter = false;

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  });
  res.end(JSON.stringify(body));
}

async function readBody(req, limit = MAX_BODY_BYTES) {
  const declaredLength = Number(req.headers["content-length"] || 0);
  if (declaredLength > limit) throw Object.assign(new Error("Request too large"), { status: 413 });
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw Object.assign(new Error("Request too large"), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseCookies(req) {
  return Object.fromEntries((req.headers.cookie || "").split(";").map((part) => {
    const index = part.indexOf("=");
    if (index < 0) return ["", ""];
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    try { return [name, decodeURIComponent(value)]; } catch { return [name, ""]; }
  }).filter(([name]) => name));
}

function safeEqual(left, right) {
  const a = createHash("sha256").update(String(left)).digest();
  const b = createHash("sha256").update(String(right)).digest();
  return timingSafeEqual(a, b);
}

function accessCode(env) { return String(env.ACCESS_CODE || "").trim(); }

function authorized(req, env) {
  const secret = accessCode(env);
  if (!secret) return true;
  const token = parseCookies(req).saras_access || "";
  const [issued, signature, extra] = token.split(".");
  if (!issued || !signature || extra || !/^\d+$/.test(issued)) return false;
  const age = Math.floor(Date.now() / 1000) - Number(issued);
  if (age < 0 || age > 24 * 60 * 60) return false;
  return safeEqual(signature, createHmac("sha256", secret).update(issued).digest("hex"));
}

function secureRequest(req) {
  return (req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
}

async function parseRequestBody(req) {
  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  if (!contentType.startsWith("application/json")) {
    return { error: { status: 415, message: "Expected a JSON request." } };
  }
  try {
    return { value: JSON.parse((await readBody(req)).toString("utf8")) };
  } catch (error) {
    if (error.status) throw error;
    return { error: { status: 400, message: "Invalid request body." } };
  }
}

function clientIp(req) {
  return String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "unknown").split(",")[0].trim();
}

function visitorKey(req, env) {
  const identity = `${accessCode(env) || "local"}\n${clientIp(req)}`;
  return createHash("sha256").update(identity).digest("hex");
}

async function redisRateLimit(key, env) {
  const url = String(env.UPSTASH_REDIS_REST_URL || "").replace(/\/$/, "");
  const token = env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  const now = Math.floor(Date.now() / 1000);
  const windowId = Math.floor(now / RATE_WINDOW_SECONDS);
  const retryAfter = RATE_WINDOW_SECONDS - (now % RATE_WINDOW_SECONDS);
  const redisKey = `saras:rate:${windowId}:${key}`;
  const response = await fetch(url + "/pipeline", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify([["INCR", redisKey], ["EXPIRE", redisKey, RATE_WINDOW_SECONDS, "NX"]]),
  });
  if (!response.ok) throw new Error("Rate limit store unavailable");
  const results = await response.json();
  const count = Number(results?.[0]?.result);
  if (!Number.isFinite(count)) throw new Error("Rate limit store returned an invalid result");
  return count > RATE_LIMIT ? retryAfter : 0;
}

async function consumeRateLimit(req, env) {
  const key = visitorKey(req, env);
  try {
    const result = await redisRateLimit(key, env);
    if (result !== null) return result;
  } catch {
    if (!warnedLocalLimiter) {
      console.warn("Saras rate limit: Upstash unavailable; using best-effort process-local limits.");
      warnedLocalLimiter = true;
    }
  }
  if (!env.UPSTASH_REDIS_REST_URL || !env.UPSTASH_REDIS_REST_TOKEN) {
    if (!warnedLocalLimiter) {
      console.warn("Saras rate limit: Upstash is not configured; using best-effort process-local limits.");
      warnedLocalLimiter = true;
    }
  }
  const now = Date.now();
  const bucket = (localRequests.get(key) || []).filter((time) => now - time < RATE_WINDOW_SECONDS * 1000);
  if (bucket.length >= RATE_LIMIT) {
    localRequests.set(key, bucket);
    return Math.max(1, Math.ceil((RATE_WINDOW_SECONDS * 1000 - (now - bucket[0])) / 1000));
  }
  bucket.push(now);
  localRequests.set(key, bucket);
  if (localRequests.size > 5000) localRequests.delete(localRequests.keys().next().value);
  return 0;
}

async function enforceProtection(req, res, env, rateLimitEnabled) {
  if (!authorized(req, env)) {
    sendJson(res, 401, { error: "Enter the access code to use live questions." });
    return false;
  }
  const retryAfter = rateLimitEnabled ? await consumeRateLimit(req, env) : 0;
  if (retryAfter) {
    sendJson(res, 429, { error: `Rate limit reached. Try again in ${Math.ceil(retryAfter / 60)} minutes.`, retryAfter }, { "retry-after": String(retryAfter) });
    return false;
  }
  return true;
}

async function callWorker(route, contentType, body, env) {
  const { default: worker } = await import(workerURL.href);
  return worker.fetch(new Request(`http://localhost/${route}`, {
    method: "POST", headers: { "content-type": contentType }, body,
  }), env);
}

function inlineCardDocument(html, katex, helper) {
  const inlineScript = (source) => source.replace(/<\/script/gi, "<\\/script");
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'"><style>body{margin:12px;font:15px system-ui;color:#222620}canvas,svg{max-width:100%;height:auto}</style><script>${inlineScript(katex)}</script><script>${inlineScript(helper)}</script><body>${html}</body>`;
}

let cardLibraries;
function loadCardLibraries() {
  cardLibraries ||= Promise.all([
    fs.readFile(path.join(ROOT, "src/visuals/cardlib/saras-draw.js"), "utf8"),
    fs.readFile(path.join(ROOT, "node_modules/katex/dist/katex.min.js"), "utf8"),
  ]);
  return cardLibraries;
}

// Turns a parsed visual's HTML into something the page can frame: a whole
// sandboxed document (Vercel, where instances share no memory) or a /card URL.
async function prepareEvent(event, inlineCards) {
  if (event.type !== "visual") return event;
  const { html, ...metadata } = event;
  if (inlineCards) {
    const [helper, katex] = await loadCardLibraries();
    return { ...metadata, document: inlineCardDocument(html, katex, helper) };
  }
  const id = randomUUID();
  cards.set(id, html);
  if (cards.size > 120) cards.delete(cards.keys().next().value);
  return { ...metadata, url: "/card/" + id };
}

async function prepareReply(reply, { inlineCards = false, skipEvents = 0 } = {}) {
  const parsed = parseReply(reply, { final: true });
  parsed.events = await Promise.all(parsed.events.slice(skipEvents).map((event) => prepareEvent(event, inlineCards)));
  const pointing = parsePointingCoordinates(parsed.pointTag);
  return {
    ...parsed,
    pointing: pointing.coordinate ? { coordinate: pointing.coordinate, label: pointing.elementLabel } : null,
  };
}

function imageLabel(image) {
  return `screen 1 of 1 — cursor is on this screen (primary focus) (image dimensions: ${image.width}x${image.height} pixels)`;
}

async function streamAskResult(result, res, image, inlineCards) {
  if (!result.ok) return sendJson(res, 502, { error: "The answer service is unavailable. Check the server configuration." });
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive" });
  const emit = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`);
  let text = "";
  let pending = "";
  let sentEvents = 0;
  // A Hindi letter can be split across two network chunks, so decode as a stream.
  const decoder = new TextDecoder();
  for await (const chunk of result.body) {
    pending += decoder.decode(chunk, { stream: true });
    const events = pending.split(/\r?\n\r?\n/);
    pending = events.pop() || "";
    for (const event of events) {
      const data = event.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n");
      if (!data || data === "[DONE]") continue;
      let parsed;
      try { parsed = JSON.parse(data); } catch { continue; }
      if (parsed.type === "content_block_delta" && typeof parsed.delta?.text === "string") {
        text += parsed.delta.text;
        // Send board steps, diagrams and 3D parts the moment each one is
        // complete, like the desktop app, so the page can show them as the
        // voice reaches them instead of after the whole answer.
        const partial = parseReply(text);
        const events = await Promise.all(partial.events.slice(sentEvents).map((item) => prepareEvent(item, inlineCards)));
        sentEvents = partial.events.length;
        emit(events.length ? { progress: partial.speakable, events } : { progress: partial.speakable });
      }
    }
  }
  if (pending.trim()) {
    const data = pending.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5).trim();
    if (data && data !== "[DONE]") {
      try {
        const parsed = JSON.parse(data);
        if (parsed.type === "content_block_delta" && typeof parsed.delta?.text === "string") text += parsed.delta.text;
      } catch {}
    }
  }
  // Events already streamed are not sent again; the page keeps its copies.
  const reply = await prepareReply(text, { inlineCards, skipEvents: sentEvents });
  emit({ reply: { ...reply, eventsStart: sentEvents, history: compactReplyForHistory(text).trim(), frameSize: image ? { width: image.width, height: image.height } : null } });
  res.end();
}

async function handleAsk(req, res, env, inlineCards, rateLimitEnabled, streaming) {
  if (!await enforceProtection(req, res, env, rateLimitEnabled)) return;
  const body = await parseRequestBody(req);
  if (body.error) return sendJson(res, body.error.status, { error: body.error.message });
  if (!env.ANTHROPIC_API_KEY) return sendJson(res, 503, { error: "key not set" });
  const { question, image, threeD, history } = body.value || {};
  if (typeof question !== "string" || !question.trim() || question.length > MAX_QUESTION_LENGTH) {
    return sendJson(res, 400, { error: "Enter a question under 4,000 characters." });
  }
  if (image && (typeof image.base64 !== "string" || !Number.isInteger(image.width) || !Number.isInteger(image.height) || image.width < 1 || image.height < 1)) {
    return sendJson(res, 400, { error: "The screen frame is invalid. Share your screen again and retry." });
  }
  const content = [];
  if (image) {
    content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: image.base64 } });
    content.push({ type: "text", text: imageLabel(image) });
  }
  content.push({ type: "text", text: question });
  // Earlier questions in this chat, so follow-ups ("now rotate it", "why?")
  // work like they do in the desktop app.
  const messages = [];
  let historyCharacters = 0;
  for (const exchange of (Array.isArray(history) ? history : []).slice(-6)) {
    if (typeof exchange?.question !== "string" || typeof exchange?.answer !== "string") continue;
    if (!exchange.question.trim() || !exchange.answer.trim()) continue;
    historyCharacters += exchange.question.length + exchange.answer.length;
    if (historyCharacters > 60000) break;
    messages.push({ role: "user", content: exchange.question.slice(0, MAX_QUESTION_LENGTH) });
    messages.push({ role: "assistant", content: exchange.answer });
  }
  messages.push({ role: "user", content });
  const model = env.SARAS_MODEL || "claude-sonnet-5-5";
  const system = buildSystemPrompt({ allowThreeD: threeD === true });
  const chatRequest = { model, max_tokens: 8000, stream: streaming, system, messages };
  // Same as the desktop app: Sonnet 5.5 thinks by default, which delays the
  // first word by half a minute, so only let it think between tool calls.
  if (/sonnet-5-5/.test(model)) chatRequest.thinking = { type: "between_tools" };
  const result = await callWorker("chat", "application/json", JSON.stringify(chatRequest), env);
  if (streaming) return streamAskResult(result, res, image, inlineCards);
  if (!result.ok) return sendJson(res, 502, { error: "The answer service is unavailable. Check the server configuration." });
  const message = await result.json();
  const text = message.content.filter((item) => item.type === "text").map((item) => item.text).join("");
  return sendJson(res, 200, {
    ...await prepareReply(text, { inlineCards }),
    history: compactReplyForHistory(text).trim(),
    frameSize: image ? { width: image.width, height: image.height } : null,
  });
}

async function handleTranscribe(req, res, env, maxTranscribeBytes, rateLimitEnabled) {
  if (!await enforceProtection(req, res, env, rateLimitEnabled)) return;
  if (!env.SARVAM_API_KEY) return sendJson(res, 503, { error: "Sarvam key not set. Use typing instead." });
  if (!env.ANTHROPIC_API_KEY) return sendJson(res, 503, { error: "key not set" });
  const type = String(req.headers["content-type"] || "");
  if (!type.toLowerCase().startsWith("multipart/form-data;")) return sendJson(res, 415, { error: "Expected an audio upload." });
  const result = await callWorker("transcribe", type, await readBody(req, maxTranscribeBytes), env);
  if (!result.ok) return sendJson(res, 502, { error: "Could not transcribe the audio." });
  const { transcript } = await result.json();
  return sendJson(res, 200, { transcript });
}

const MAX_SPEECH_LENGTH = 1500;

// Speaks one part of a live answer with Sarvam's voice, like the desktop app.
// It checks the access code but does not use up the question rate limit,
// since one answer is spoken in several parts.
async function handleSpeak(req, res, env) {
  if (!authorized(req, env)) return sendJson(res, 401, { error: "Enter the access code to use live questions." });
  if (!env.SARVAM_API_KEY) return sendJson(res, 503, { error: "Sarvam key not set." });
  const body = await parseRequestBody(req);
  if (body.error) return sendJson(res, body.error.status, { error: body.error.message });
  const text = typeof body.value?.text === "string" ? body.value.text.trim() : "";
  if (!text || text.length > MAX_SPEECH_LENGTH) return sendJson(res, 400, { error: `Send between 1 and ${MAX_SPEECH_LENGTH} characters.` });
  const language = /\p{Script=Devanagari}/u.test(text) ? "hi-IN" : /\p{Script=Tamil}/u.test(text) ? "ta-IN" : "en-IN";
  const result = await callWorker("tts", "application/json", JSON.stringify({
    text, language_code: language, model: "bulbul:v3", speaker: "shubh", pace: 1,
    output_audio_codec: "mp3", enable_preprocessing: true,
  }), env);
  if (!result.ok) return sendJson(res, 502, { error: "Could not create the voice." });
  const { audios = [] } = await result.json();
  if (!audios.length) return sendJson(res, 502, { error: "Could not create the voice." });
  const audio = Buffer.concat(audios.map((chunk) => Buffer.from(chunk, "base64"))).toString("base64");
  return sendJson(res, 200, { audio: `data:audio/mpeg;base64,${audio}` });
}

async function renderCard(req, res, id) {
  const html = cards.get(id);
  if (!html) return sendJson(res, 404, { error: "Diagram not found" });
  const [helper, katex] = await Promise.all([
    fs.readFile(path.join(ROOT, "src/visuals/cardlib/saras-draw.js"), "utf8"),
    fs.readFile(path.join(ROOT, "node_modules/katex/dist/katex.min.js"), "utf8"),
  ]);
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'",
    "cache-control": "no-store",
  });
  res.end(inlineCardDocument(html, katex, helper));
}

function sceneDocument() {
  return `<!doctype html><meta charset="utf-8"><script type="importmap">{"imports":{"three":"/scene-lib/three/build/three.module.js","three/addons/":"/scene-lib/three/examples/jsm/"}}</script><body><script type="module" src="/scene-lib/engine.js"></script></body>`;
}

function envFromProcess() {
  return {
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY?.trim(),
    SARVAM_API_KEY: process.env.SARVAM_API_KEY?.trim(),
    SARAS_MODEL: process.env.SARAS_MODEL,
    ACCESS_CODE: process.env.ACCESS_CODE,
    UPSTASH_REDIS_REST_URL: process.env.UPSTASH_REDIS_REST_URL,
    UPSTASH_REDIS_REST_TOKEN: process.env.UPSTASH_REDIS_REST_TOKEN,
  };
}

function createHandler({ env = envFromProcess(), inlineCards = false, rateLimitEnabled = false, streaming = false, maxTranscribeBytes = 6_000_000, staticRoot = ROOT } = {}) {
  return async function handle(req, res) {
    try {
      const url = new URL(req.url, "http://localhost");
      let route = url.pathname;
      if (route === "/api/scene") route = "/scene";
      if (route.startsWith("/api/card/")) route = "/card/" + route.slice("/api/card/".length);
      if (req.method === "GET") {
        if (route === "/api/status") {
          const anthropic = Boolean(env.ANTHROPIC_API_KEY);
          const sarvam = Boolean(env.SARVAM_API_KEY);
          const accessRequired = Boolean(accessCode(env));
          return sendJson(res, 200, {
            anthropic, sarvam, chat: anthropic, voice: anthropic && sarvam,
            accessRequired, authorized: !accessRequired || authorized(req, env),
          });
        }
        if (route === "/api/demo") {
          const id = url.searchParams.get("id");
          return Object.hasOwn(demos, id)
            ? sendJson(res, 200, {
              ...await prepareReply(demos[id], { inlineCards }),
              narration: demoNarration[id].map((text, index) => ({ text, audio: `/audio/${id}-${index + 1}.mp3` })),
            })
            : sendJson(res, 404, { error: "Demo not found" });
        }
        if (route.startsWith("/card/")) return renderCard(req, res, route.slice(6));
        if (route === "/scene") {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'" });
          return res.end(sceneDocument());
        }
        if (route === "/api/access") return sendJson(res, 405, { error: "Use POST to submit the access code." }, { allow: "POST" });
        const font = /^\/fonts\/(KaTeX_[A-Za-z0-9_-]+\.woff2?)$/.exec(route);
        const audio = /^\/audio\/((?:flight-[1-3]|math-[1-5]|rocket-[1-2]|leaf-[1-3]|gears-1)\.mp3)$/.exec(route);
        const staticAssets = new Map([
          ["/", ["web/index.html", "text/html; charset=utf-8"]],
          ["/app.js", ["web/app.js", "application/javascript"]],
          ["/app.css", ["web/app.css", "text/css"]],
          ["/katex.js", ["node_modules/katex/dist/katex.min.js", "application/javascript"]],
          ["/katex.css", ["node_modules/katex/dist/katex.min.css", "text/css"]],
        ]);
        const asset = staticAssets.get(route)
          || (font && ["node_modules/katex/dist/fonts/" + font[1], "font/woff2"])
          || (audio && ["web/audio/" + audio[1], "audio/mpeg"]);
        if (asset) {
          const data = await fs.readFile(path.join(staticRoot, asset[0]));
          res.writeHead(200, { "content-type": asset[1], "x-content-type-options": "nosniff" });
          return res.end(data);
        }
        if (route === "/scene-lib/engine.js" || /^\/scene-lib\/three\/(?:build\/three\.module\.js|examples\/jsm\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.js)$/.test(route)) {
          const filename = route === "/scene-lib/engine.js" ? "src/visuals/cardlib/scene-engine.js" : "node_modules/" + route.slice("/scene-lib/".length);
          const data = await fs.readFile(path.join(staticRoot, filename));
          res.writeHead(200, { "content-type": "application/javascript", "access-control-allow-origin": "*" });
          return res.end(data);
        }
      }
      if (req.method === "POST" && route === "/api/access") {
        if (!accessCode(env)) return sendJson(res, 200, { authorized: true });
        const body = await parseRequestBody(req);
        if (body.error) return sendJson(res, body.error.status, { error: body.error.message });
        if (!safeEqual(body.value?.code || "", accessCode(env))) return sendJson(res, 401, { error: "That access code didn’t match. Try again." });
        const issued = String(Math.floor(Date.now() / 1000));
        const signature = createHmac("sha256", accessCode(env)).update(issued).digest("hex");
        const secure = process.env.VERCEL || secureRequest(req) ? "; Secure" : "";
        res.setHeader("set-cookie", `saras_access=${issued}.${signature}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400${secure}`);
        return sendJson(res, 200, { authorized: true });
      }
      if (req.method === "POST" && route === "/api/ask") return await handleAsk(req, res, env, inlineCards, rateLimitEnabled, streaming);
      if (req.method === "POST" && route === "/api/speak") return await handleSpeak(req, res, env);
      if (req.method === "POST" && route === "/api/transcribe") return await handleTranscribe(req, res, env, maxTranscribeBytes, rateLimitEnabled);
      return sendJson(res, 404, { error: "Not found" });
    } catch (error) {
      console.error(`Saras ${req.method} ${req.url} failed:`, error);
      if (res.headersSent) return res.end();
      const status = error.status || 500;
      const message = status === 413 ? "Request body is over 4 MB. Reduce the frame or recording and try again."
        : status === 400 ? "Invalid request body."
          : "Could not complete the request.";
      return sendJson(res, status, { error: message });
    }
  };
}

module.exports = { createHandler, MAX_BODY_BYTES };
