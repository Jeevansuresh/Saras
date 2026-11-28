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
 */

interface Env {
  ANTHROPIC_API_KEY: string;
  SARVAM_API_KEY: string;
}

const sarvamSpeechToTextURL = "https://api.sarvam.ai/speech-to-text";
const sarvamTextToSpeechURL = "https://api.sarvam.ai/text-to-speech";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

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

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function handleChat(request: Request, env: Env): Promise<Response> {
  const body = await request.text();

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
