const http = require("node:http");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { parseReply } = require("../src/visuals/replyParser");
const demoNarration = require("./demo-narration.json");
const additionalDemos = require("./additional-demos.cjs");
const { boardDemoReply, planeDemoReply } = require("../src/visuals/demoReply");
const { buildSystemPrompt } = require("../src/systemPrompt");

const root = path.resolve(__dirname, "..");
const demos = { math: boardDemoReply, flight: planeDemoReply, ...additionalDemos };
const env = {
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY?.trim(),
  SARVAM_API_KEY: process.env.SARVAM_API_KEY?.trim(),
};
const cards = new Map();
const model = process.env.SARAS_MODEL || "claude-sonnet-5-5";
const workerURL = pathToFileURL(path.join(root, "worker/src/index.ts"));
const assets = new Map([
  ["/", ["web/index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["web/app.js", "application/javascript"]],
  ["/app.css", ["web/app.css", "text/css"]],
  ["/katex.js", ["node_modules/katex/dist/katex.min.js", "application/javascript"]],
  ["/katex.css", ["node_modules/katex/dist/katex.min.css", "text/css"]],
]);

function json(response, status, body) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

async function readBody(request, limit) {
  let length = 0;
  const chunks = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length > limit) {
      const error = new Error("Request too large");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function callWorker(route, contentType, body) {
  const { default: worker } = await import(workerURL.href);
  return worker.fetch(new Request("http://localhost/" + route, {
    method: "POST", headers: { "content-type": contentType }, body,
  }), env);
}

function prepareReply(reply) {
  const parsed = parseReply(reply, { final: true });
  parsed.events = parsed.events.map((event) => {
    if (event.type !== "visual") return event;
    const { html, ...metadata } = event;
    const id = randomUUID();
    cards.set(id, html);
    if (cards.size > 120) cards.delete(cards.keys().next().value);
    return { ...metadata, url: "/card/" + id };
  });
  return parsed;
}

async function main() {
  const helper = await fs.readFile(path.join(root, "src/visuals/cardlib/saras-draw.js"), "utf8");
  const katex = await fs.readFile(path.join(root, "node_modules/katex/dist/katex.min.js"), "utf8");
  const inlineScript = (source) => source.replace(/<\/script/gi, "<\\/script");
  http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://localhost");
      const route = url.pathname;
      if (request.method === "GET") {
        if (route === "/api/status") return json(response, 200, { chat: Boolean(env.ANTHROPIC_API_KEY), voice: Boolean(env.ANTHROPIC_API_KEY && env.SARVAM_API_KEY) });
        if (route === "/api/demo") {
          const id = url.searchParams.get("id");
          return Object.hasOwn(demos, id)
            ? json(response, 200, {
                ...prepareReply(demos[id]),
                narration: demoNarration[id].map((text, index) => ({ text, audio: `/audio/${id}-${index + 1}.mp3` })),
              })
            : json(response, 404, { error: "Demo not found" });
        }
        if (route.startsWith("/card/")) {
          const html = cards.get(route.slice(6));
          if (!html) return json(response, 404, { error: "Diagram not found" });
          response.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy": "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'",
            "cache-control": "no-store",
          });
          return response.end(`<!doctype html><meta charset="utf-8">
<style>body{margin:12px;font:15px system-ui;color:#222620}canvas,svg{max-width:100%;height:auto}</style>
<script>${inlineScript(katex)}</script><script>${inlineScript(helper)}</script><body>${html}</body>`);
        }
        if (route === "/scene") {
          response.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy": "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'",
          });
          return response.end(`<!doctype html><meta charset="utf-8">
<script type="importmap">{"imports":{"three":"/scene-lib/three/build/three.module.js","three/addons/":"/scene-lib/three/examples/jsm/"}}</script>
<body><script type="module" src="/scene-lib/engine.js"></script></body>`);
        }
        if (route === "/scene-lib/engine.js" ||
          /^\/scene-lib\/three\/(?:build\/three\.module\.js|examples\/jsm\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.js)$/.test(route)) {
          const filename = route === "/scene-lib/engine.js" ? "src/visuals/cardlib/scene-engine.js"
            : "node_modules/" + route.slice("/scene-lib/".length);
          const data = await fs.readFile(path.join(root, filename));
          response.writeHead(200, { "content-type": "application/javascript", "access-control-allow-origin": "*" });
          return response.end(data);
        }
        const font = /^\/fonts\/(KaTeX_[A-Za-z0-9_-]+\.woff2?)$/.exec(route);
        const audio = /^\/audio\/((?:flight-[1-3]|math-[1-5]|rocket-[1-2]|leaf-[1-3]|gears-1)\.mp3)$/.exec(route);
        const asset = assets.get(route)
          || (font && ["node_modules/katex/dist/fonts/" + font[1], "font/woff2"])
          || (audio && ["web/audio/" + audio[1], "audio/mpeg"]);
        if (asset) {
          const data = await fs.readFile(path.join(root, asset[0]));
          response.writeHead(200, { "content-type": asset[1], "x-content-type-options": "nosniff" });
          return response.end(data);
        }
      }
      if (request.method === "POST" && route === "/api/ask") {
        if (!env.ANTHROPIC_API_KEY) return json(response, 503, { error: "key not set" });
        const { question } = JSON.parse(await readBody(request, 16000));
        if (typeof question !== "string" || !question.trim() || question.length > 4000) {
          return json(response, 400, { error: "Enter a question under 4,000 characters." });
        }
        const result = await callWorker("chat", "application/json", JSON.stringify({
          model, max_tokens: 6000, stream: false, system: buildSystemPrompt(),
          messages: [{ role: "user", content: question }],
        }));
        if (!result.ok) return json(response, 502, { error: "The answer service is unavailable. Check the server configuration." });
        const message = await result.json();
        const text = message.content.filter((item) => item.type === "text").map((item) => item.text).join("");
        return json(response, 200, prepareReply(text));
      }
      if (request.method === "POST" && route === "/api/transcribe") {
        if (!env.ANTHROPIC_API_KEY || !env.SARVAM_API_KEY) return json(response, 503, { error: "key not set" });
        const type = request.headers["content-type"] || "";
        if (!type.startsWith("multipart/form-data;")) return json(response, 415, { error: "Expected an audio upload." });
        const result = await callWorker("transcribe", type, await readBody(request, 6_000_000));
        if (!result.ok) return json(response, 502, { error: "Could not transcribe the audio." });
        const { transcript } = await result.json();
        return json(response, 200, { transcript });
      }
      return json(response, 404, { error: "Not found" });
    } catch (error) {
      if (!response.headersSent) json(response, error.status || (error instanceof SyntaxError ? 400 : 500), { error: "Could not complete the request." });
    }
  }).listen(8080, "0.0.0.0", () => console.log("Saras listening at http://localhost:8080"));
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
