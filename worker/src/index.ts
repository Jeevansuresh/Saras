/**
 * Saras Proxy Worker
 *
 * Proxies requests to Claude and Sarvam AI so the app never ships with raw
 * API keys. Keys are stored as Cloudflare secrets (or worker/.dev.vars locally).
 *
 * Routes:
 *   POST /chat        → Anthropic Messages API (streaming)
 *   POST /transcribe  → Sarvam speech-to-text (saaras), multipart audio in, JSON out
 *   POST /tts         → Sarvam text-to-speech (bulbul), JSON in, JSON (base64 audio) out
 *   GET  /transcribe-stream (WebSocket) → Sarvam real-time speech-to-text,
 *        relayed both ways so the key never leaves the Worker
 */

interface Env {
  ANTHROPIC_API_KEY: string;
  SARVAM_API_KEY: string;
}

const sarvamSpeechToTextURL = "https://api.sarvam.ai/speech-to-text";
const sarvamTextToSpeechURL = "https://api.sarvam.ai/text-to-speech";
const sarvamRealtimeSpeechToTextURL = "https://api.sarvam.ai/speech-to-text-realtime/ws";
// Query parameters the app may pass through to Sarvam's real-time endpoint.
const realtimeSpeechToTextParameters = [
  "language_code", "model", "mode", "endpointing", "encoding", "sample_rate", "stream_type", "prompt", "keyterms",
];
const maximumChatRequestBytes = 30_000_000;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/transcribe-stream") {
      try {
        return await handleRealtimeTranscription(request, env, url);
      } catch (error) {
        console.error("[/transcribe-stream] Unhandled error:", error);
        return jsonResponse({ error: String(error) }, 500);
      }
    }

    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405 });
    }

    try {
      if (url.pathname === "/chat") {
        return await handleChat(request, env);
      }

      if (url.pathname === "/transcribe") {
        return await handleTranscribe(request, env);
      }

      if (url.pathname === "/tts") {
        return await handleTextToSpeech(request, env);
      }
    } catch (error) {
      console.error(`[${url.pathname}] Unhandled error:`, error);
      return jsonResponse({ error: String(error) }, 500);
    }

    return new Response("Not found", { status: 404 });
  },
};

/**
 * Opens Sarvam's real-time speech-to-text WebSocket with the key in a header
 * and relays messages between it and the app's WebSocket, unchanged.
 */
async function handleRealtimeTranscription(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return jsonResponse({ error: "expected a WebSocket upgrade" }, 426);
  }

  const upstreamURL = new URL(sarvamRealtimeSpeechToTextURL);
  for (const name of realtimeSpeechToTextParameters) {
    const value = url.searchParams.get(name);
    if (value) upstreamURL.searchParams.set(name, value);
  }

  const upstreamResponse = await fetch(upstreamURL.toString(), {
    headers: { Upgrade: "websocket", "api-subscription-key": env.SARVAM_API_KEY },
  });
  const upstreamSocket = upstreamResponse.webSocket;
  if (!upstreamSocket) {
    const detail = await upstreamResponse.text().catch(() => "");
    return jsonResponse({ error: `Sarvam refused the WebSocket (HTTP ${upstreamResponse.status})`, detail: detail.slice(0, 300) }, 502);
  }
  upstreamSocket.accept();

  const [appSocket, relaySocket] = Object.values(new WebSocketPair());
  relaySocket.accept();

  // 1005, 1006 and 1015 are reserved and can't be sent in a close frame.
  const sendableCloseCode = (code: number) => (code >= 1000 && code < 5000 && ![1005, 1006, 1015].includes(code) ? code : 1000);
  const closeBoth = (code: number, reason: string) => {
    for (const socket of [relaySocket, upstreamSocket]) {
      try { socket.close(sendableCloseCode(code), reason.slice(0, 120)); } catch { /* already closed */ }
    }
  };

  relaySocket.addEventListener("message", (event) => {
    try { upstreamSocket.send(event.data); } catch { closeBoth(1011, "upstream send failed"); }
  });
  upstreamSocket.addEventListener("message", (event) => {
    try { relaySocket.send(event.data); } catch { closeBoth(1011, "app send failed"); }
  });
  relaySocket.addEventListener("close", (event) => closeBoth(event.code, event.reason || "app closed"));
  upstreamSocket.addEventListener("close", (event) => closeBoth(event.code, event.reason || "sarvam closed"));
  relaySocket.addEventListener("error", () => closeBoth(1011, "app socket error"));
  upstreamSocket.addEventListener("error", () => closeBoth(1011, "sarvam socket error"));

  return new Response(null, { status: 101, webSocket: appSocket });
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function handleChat(request: Request, env: Env): Promise<Response> {
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > maximumChatRequestBytes) {
    return jsonResponse({ error: "chat request is too large" }, 413);
  }

  const incomingBody = await readChatRequestBody(request, maximumChatRequestBytes);
  if (incomingBody === null) return jsonResponse({ error: "chat request is too large" }, 413);

  let chatRequest: Record<string, unknown>;
  try {
    chatRequest = JSON.parse(incomingBody) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "chat request must be valid JSON" }, 400);
  }

  const selectedArea = chatRequest.selected_area === true;
  const annotatedArea = chatRequest.annotated_area === true;
  delete chatRequest.selected_area;
  delete chatRequest.annotated_area;
  const systemPrompt = chatRequest.system;
  if (annotatedArea && typeof systemPrompt === "string") {
    chatRequest.system = `${systemPrompt}\n\nThe user annotated the selected screen area. Image 1 is the clean crop. Image 2 is the same crop with marks drawn by the user. Treat those marks as the user's pointers: "this", "here", and "what's wrong with this" refer to what is circled, highlighted, or indicated by an arrow. The marks are user annotations, not part of the app. Do not describe the marks themselves unless asked.`;
  } else if (selectedArea && typeof systemPrompt === "string") {
    chatRequest.system = `${systemPrompt}\n\nThe user selected a screen area. Image 1 is the selected crop and is the primary focus. Image 2 is the full selected display for context. If pointing within Image 1, use crop-relative coordinates without a screen suffix. If pointing elsewhere on Image 2, use Image 2 coordinates and append :screen2 to the POINT tag.`;
  }
  const body = JSON.stringify(chatRequest);
  if (new TextEncoder().encode(body).byteLength > maximumChatRequestBytes) {
    return jsonResponse({ error: "chat request is too large" }, 413);
  }

  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body,
  });

  if (!response.ok) {
    const errorBody = await response.text();
    console.error(`[/chat] Anthropic API error ${response.status}: ${errorBody}`);
    return new Response(errorBody, {
      status: response.status,
      headers: { "content-type": "application/json" },
    });
  }

  return new Response(response.body, {
    status: response.status,
    headers: {
      "content-type": response.headers.get("content-type") || "text/event-stream",
      "cache-control": "no-cache",
    },
  });
}

async function readChatRequestBody(request: Request, maximumBytes: number): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maximumBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }

  const bodyBytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bodyBytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bodyBytes);
}

/**
 * Forwards the app's multipart form (file, model, mode, language_code) to
 * Sarvam unchanged, adding the API key.
 */
async function handleTranscribe(request: Request, env: Env): Promise<Response> {
  if (!env.SARVAM_API_KEY) {
    return jsonResponse({ error: "SARVAM_API_KEY is not set on the worker" }, 500);
  }

  const incomingForm = await request.formData();

  const response = await fetch(sarvamSpeechToTextURL, {
    method: "POST",
    headers: { "api-subscription-key": env.SARVAM_API_KEY },
    body: incomingForm,
  });

  const responseBody = await response.text();
  if (!response.ok) {
    console.error(`[/transcribe] Sarvam STT error ${response.status}: ${responseBody}`);
  }
  return new Response(responseBody, {
    status: response.status,
    headers: { "content-type": "application/json" },
  });
}

/** Forwards a Sarvam text-to-speech JSON body, adding the API key. */
async function handleTextToSpeech(request: Request, env: Env): Promise<Response> {
  if (!env.SARVAM_API_KEY) {
    return jsonResponse({ error: "SARVAM_API_KEY is not set on the worker" }, 500);
  }

  const body = await request.text();

  const response = await fetch(sarvamTextToSpeechURL, {
    method: "POST",
    headers: {
      "api-subscription-key": env.SARVAM_API_KEY,
      "content-type": "application/json",
    },
    body,
  });

  const responseBody = await response.text();
  if (!response.ok) {
    console.error(`[/tts] Sarvam TTS error ${response.status}: ${responseBody}`);
  }
  return new Response(responseBody, {
    status: response.status,
    headers: { "content-type": "application/json" },
  });
}
