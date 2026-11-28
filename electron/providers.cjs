const WebSocket = require("ws");

class SarvamRealtimeSttProvider {
  constructor(apiKey, callbacks) {
    this.apiKey = apiKey;
    this.callbacks = callbacks;
    this.socket = null;
  }

  connect() {
    const params = new URLSearchParams({
      model: "saaras:v4",
      language_code: "auto",
      stream_type: "fast",
      mode: "transcribe",
      endpointing: "vad",
      encoding: "linear16",
      sample_rate: "16000",
      threshold: "0.3",
      silence_duration_ms: "1200",
      min_speech_duration_ms: "300",
      return_timestamps: "true",
      prompt: "Indian student asking about a screen or lesson. Hindi, English, and Hinglish code-mixing is normal. Preserve scientific terms in English.",
    });
    this.socket = new WebSocket(`wss://api.sarvam.ai/speech-to-text-realtime/ws?${params}`, {
      headers: { "api-subscription-key": this.apiKey },
      handshakeTimeout: 12000,
    });

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Sarvam connection timed out.")), 13000);
      this.socket.once("open", () => {
        clearTimeout(timer);
        resolve();
      });
      this.socket.once("error", (error) => {
        clearTimeout(timer);
        reject(new Error(`Sarvam STT connection failed: ${error.message}`));
      });
      this.socket.on("message", (raw) => {
        try {
          const event = JSON.parse(raw.toString());
          if (event.event === "transcript.partial") this.callbacks.onPartial?.(event);
          else if (event.event === "transcript.final") this.callbacks.onFinal?.(event);
          else if (event.event === "vad.speech_start") this.callbacks.onSpeechStart?.(event);
          else if (event.event === "vad.speech_end") this.callbacks.onSpeechEnd?.(event);
          else if (event.event === "error") this.callbacks.onError?.(event);
        } catch {
          this.callbacks.onError?.({ message: "Could not read a Sarvam transcription event." });
        }
      });
      this.socket.on("close", (code, reason) => {
        clearTimeout(timer);
        this.callbacks.onClose?.({ code, reason: reason.toString() });
      });
    });
  }

  sendAudio(base64Pcm) {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({ event: "audio_input", audio: base64Pcm }));
    }
  }

  close() {
    if (this.socket && this.socket.readyState < WebSocket.CLOSING) {
      try { this.socket.send(JSON.stringify({ event: "end" })); } catch { /* socket may already be closing */ }
      this.socket.close();
    }
    this.socket = null;
  }
}

class OpenAiVisionTutorProvider {
  constructor(apiKey, model) {
    this.apiKey = apiKey;
    this.model = model || "gpt-4.1-mini";
  }

  async explain({ question, screenshot, conversation, slower, confusionCount = 0, isCheckAnswer = false }) {
    const system = [
      "You are a warm, patient female voice tutor for Indian students. Answer in the student's dominant language for this turn; Hindi, English, and Hinglish code-mixing are all normal. Keep scientific terms in English inside Hindi sentences.",
      "Use the attached screenshot to resolve words like 'this', 'ye', and visible equations. Teach only what is visible or what the question asks. If the target is genuinely ambiguous, ask one short clarification instead of guessing.",
      "Return strict JSON matching the supplied schema. Give 2-5 small steps, one idea each, and do not skip algebra or reasoning. Each line is a concise whiteboard line; each narration is a natural spoken sentence. Explain uncertainty when unsure.",
      "If the user asks to repeat, slow down, go back, skip, pause, change board language, or says they still do not understand, follow that intent from meaning. Scientific notation on the board should stay legible.",
      isCheckAnswer ? "The student is answering your previous quick-check question. Judge the answer from the prior conversation and visible work. If correct, give brief praise; if wrong, give one short hint without revealing the full answer." : "",
      confusionCount >= 3 ? "Use a completely different approach with tiny sub-steps and one small check question." : confusionCount === 2 ? "Use a concrete real-life example before the equation." : confusionCount === 1 ? "Use simpler words and shorter sub-steps." : slower ? "Use simpler words and shorter sub-steps." : "Use clear, friendly language without being childish.",
    ].join(" ");
    const history = conversation.slice(0, -1).slice(-6).map((item) => ({ role: item.role, content: item.text }));
    const userContent = [
      { type: "text", text: question },
      ...(screenshot ? [{ type: "image_url", image_url: { url: screenshot, detail: "high" } }] : []),
    ];
    const body = {
      model: this.model,
      temperature: 0.35,
      max_tokens: 900,
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "tutor_explanation",
          strict: true,
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              language: { type: "string", enum: ["en-IN", "hi-IN", "hinglish"] },
              intent: { type: "string", enum: ["explain", "pause", "repeat", "slower", "back", "skip", "language", "confused", "close"] },
              checkResult: { type: "string", enum: ["none", "correct", "wrong"] },
              clarification: { type: "string" },
              steps: {
                type: "array",
                minItems: 1,
                maxItems: 5,
                items: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    title: { type: "string" },
                    line: { type: "string" },
                    narration: { type: "string" },
                  },
                  required: ["title", "line", "narration"],
                },
              },
              checkQuestion: { type: "string" },
            },
            required: ["language", "intent", "checkResult", "clarification", "steps", "checkQuestion"],
          },
        },
      },
      messages: [
        { role: "system", content: system },
        ...history,
        { role: "user", content: userContent },
      ],
    };

    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(35000),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error?.message || `OpenAI request failed (${response.status}).`);
    }
    const payload = await response.json();
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== "string") throw new Error("The tutor returned an empty explanation.");
    const result = JSON.parse(content);
    if (!Array.isArray(result.steps) || result.steps.length === 0) throw new Error("The tutor returned no whiteboard steps.");
    return result;
  }
}

class SarvamTtsProvider {
  constructor(apiKey) {
    this.apiKey = apiKey;
  }

  async speak(text, language, pace = 1) {
    const languageCode = language === "hinglish" ? "hi-IN" : language || "en-IN";
    const response = await fetch("https://api.sarvam.ai/text-to-speech/stream", {
      method: "POST",
      headers: { "api-subscription-key": this.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        text: text.slice(0, 3400),
        model: "bulbul:v3",
        speaker: "priya",
        language_code: languageCode,
        pace,
        pitch: 0.1,
        output_audio_codec: "mp3",
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(detail || `Sarvam TTS request failed (${response.status}).`);
    }
    return Buffer.from(await response.arrayBuffer()).toString("base64");
  }
}

module.exports = { SarvamRealtimeSttProvider, OpenAiVisionTutorProvider, SarvamTtsProvider };
