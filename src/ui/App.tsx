import { useEffect, useRef, useState } from "react";

type CaptureState = "waiting" | "capturing" | "ready" | "error";

function playSoftChime() {
  try {
    const context = new AudioContext();
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.045, context.currentTime + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.42);
    gain.connect(context.destination);
    for (const [frequency, start] of [[660, 0], [880, 0.11]] as const) {
      const oscillator = context.createOscillator();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      oscillator.connect(gain);
      oscillator.start(context.currentTime + start);
      oscillator.stop(context.currentTime + start + 0.2);
    }
    window.setTimeout(() => void context.close(), 600);
  } catch { /* Audio can be unavailable on a locked or muted device. */ }
}

export function App() {
  const [captureState, setCaptureState] = useState<CaptureState>("waiting");
  const [capture, setCapture] = useState<ScreenCapture | null>(null);
  const [error, setError] = useState<ScreenCaptureError | null>(null);
  const [permission, setPermission] = useState("checking");
  const [desktopAvailable, setDesktopAvailable] = useState(false);
  const [hotkeyLabel, setHotkeyLabel] = useState("Ctrl + Shift + Space");
  const [voiceState, setVoiceState] = useState("idle");
  const [voiceMessage, setVoiceMessage] = useState("");
  const [transcript, setTranscript] = useState("");
  const [language, setLanguage] = useState("en-IN");
  const microphoneRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);

  function stopMicrophone() {
    processorRef.current?.disconnect();
    processorRef.current = null;
    audioContextRef.current?.close().catch(() => undefined);
    audioContextRef.current = null;
    microphoneRef.current?.getTracks().forEach((track) => track.stop());
    microphoneRef.current = null;
  }

  async function startMicrophone() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
      microphoneRef.current = stream;
      const context = new AudioContext({ sampleRate: 16000 });
      if (context.state === "suspended") await context.resume();
      audioContextRef.current = context;
      const source = context.createMediaStreamSource(stream);
      const processor = context.createScriptProcessor(4096, 1, 1);
      const silentOutput = context.createGain();
      silentOutput.gain.value = 0;
      processor.onaudioprocess = (event) => {
        const input = event.inputBuffer.getChannelData(0);
        const targetLength = Math.floor(input.length * 16000 / context.sampleRate);
        if (!targetLength) return;
        const pcm = new Int16Array(targetLength);
        for (let index = 0; index < targetLength; index += 1) {
          const position = index * context.sampleRate / 16000;
          const left = Math.floor(position);
          const right = Math.min(input.length - 1, left + 1);
          const fraction = position - left;
          const sample = input[left] * (1 - fraction) + input[right] * fraction;
          pcm[index] = Math.max(-1, Math.min(1, sample)) * (sample < 0 ? 32768 : 32767);
        }
        const bytes = new Uint8Array(pcm.buffer);
        let binary = "";
        for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
        window.tutorBridge?.sendPcmAudioChunk(btoa(binary));
      };
      source.connect(processor);
      processor.connect(silentOutput);
      silentOutput.connect(context.destination);
      processorRef.current = processor;
    } catch (error) {
      stopMicrophone();
      window.tutorBridge?.stopVoiceSession();
      setVoiceState("offline");
      setVoiceMessage(error instanceof Error ? error.message : "Microphone permission is required for Live Tutor.");
    }
  }

  async function startTutorSession(nextCapture: ScreenCapture) {
    const bridge = window.tutorBridge;
    if (!bridge) return;
    setVoiceState("thinking");
    setVoiceMessage("");
    try {
      const result = await bridge.startVoiceSession(nextCapture);
      if (result.mode === "live" && !result.error) await startMicrophone();
      else if (result.error) setVoiceMessage(result.error);
    } catch (sessionError) {
      setVoiceState("offline");
      setVoiceMessage(sessionError instanceof Error ? sessionError.message : "Could not start the tutor.");
    }
  }

  useEffect(() => {
    const bridge = window.tutorBridge;
    if (!bridge) return;
    setDesktopAvailable(true);
    void bridge.getScreenPermission().then(setPermission);
    void bridge.getHotkeyLabel().then((label) => setHotkeyLabel(label ?? "Shortcut unavailable"));
    const offError = bridge.onScreenCaptureError((nextError) => {
      setError(nextError);
      setCaptureState("error");
      setPermission(nextError.permission);
    });
    const offVoiceState = bridge.onVoiceState((next) => {
      setVoiceState(next.state);
      setVoiceMessage(next.message || "");
      if (next.state === "idle" || next.state === "demo") stopMicrophone();
    });
    const offTranscript = bridge.onVoiceTranscript((next) => {
      setTranscript(next.text);
    });
    const offLanguage = bridge.onVoiceLanguage((next) => setLanguage(next.language));
    const captureOff = bridge.onScreenCaptured((nextCapture) => {
      playSoftChime();
      setCapture(nextCapture);
      setCaptureState("ready");
      setError(null);
      void startTutorSession(nextCapture);
    });
    return () => {
      stopMicrophone();
      offError();
      offVoiceState();
      offTranscript();
      offLanguage();
      captureOff();
    };
  }, []);

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (!window.tutorBridge) return;
    const target = event.target as HTMLElement;
    const inToolbar = Boolean(target.closest(".toolbar"));
    window.tutorBridge.setMousePassthrough(!inToolbar);
  }

  function onToolbarLeave() {
    window.tutorBridge?.setMousePassthrough(true);
  }

  function openWhiteboard() {
    if (window.tutorBridge) window.tutorBridge.openWhiteboard();
    else window.location.search = "?mode=whiteboard";
  }

  const status = !desktopAvailable ? "Preview" : captureState === "error" ? "Capture needs attention" : voiceState === "demo" ? "Offline Demo" : voiceState === "offline" ? "Offline" : voiceState === "thinking" ? "Thinking" : voiceState === "speaking" ? "Speaking" : captureState === "ready" ? "Listening" : "Ready";

  function openSettings() {
    if (window.tutorBridge) window.tutorBridge.openSettings();
    else window.location.search = "?mode=settings";
  }

  return (
    <main className="overlay" onPointerMove={onPointerMove}>
      <header className="toolbar" onPointerLeave={onToolbarLeave}>
        <div className="brand-mark" aria-hidden="true"><span /></div>
        <div className="brand-copy">
          <span className="brand-name">Wisprx</span>
          <span className="brand-caption">voice tutor</span>
        </div>
        <span className={`state-pill ${captureState}`}><span className="state-dot" />{status}</span>
        {desktopAvailable && <span className="language-chip">{language === "hinglish" ? "Hinglish" : language.startsWith("hi") ? "Hindi" : "English"}</span>}
        <span className="shortcut-hint">{desktopAvailable ? hotkeyLabel : "⌘ ⇧ Space / Ctrl ⇧ Space"}</span>
        <button className="board-button" onClick={openWhiteboard} aria-label="Open whiteboard" title="Open whiteboard">▤</button>
        <button className="board-button settings-open" onClick={openSettings} aria-label="Settings" title="Settings">⚙</button>
        <button className="close-button" onClick={() => window.tutorBridge?.close()} aria-label="Close overlay" title="Close (Esc)">×</button>
      </header>

      <section className="content" aria-live="polite">
        {captureState === "error" ? (
          <div className="capture-error">
            <div className="error-icon">!</div>
            <div>
              <strong>Screen access is needed</strong>
              <p>{error?.message ?? "Allow screen recording, then summon again."}</p>
              {permission !== "not-required" && <button className="settings-button" onClick={() => void window.tutorBridge?.openScreenSettings()}>Open Screen Recording settings</button>}
            </div>
          </div>
        ) : capture ? (
          <div className="capture-preview">
            <img src={capture.dataUrl} alt={`Screenshot of ${capture.displayName}`} />
            <div className="capture-label"><span className="capture-check">✓</span> {capture.displayName} · {new Date(capture.capturedAt).toLocaleTimeString()}</div>
          </div>
        ) : (
          <div className="idle-content">
            <div className="listen-orb"><span className="orb-ring" /><span className="orb-center">⌘</span></div>
            <div className="idle-copy">
              <h1>{desktopAvailable ? "Ready when you are" : "Wisprx desktop preview"}</h1>
              <p>{desktopAvailable ? hotkeyLabel === "Shortcut unavailable" ? "The system shortcut could not be registered. Close apps using either shortcut and restart Wisprx." : <>Press <kbd>{hotkeyLabel}</kbd> to share your screen and start.</> : <>This browser preview shows the overlay design. Run <kbd>npm run dev</kbd> to try the desktop hotkey and screen capture.</>}</p>
            </div>
          </div>
        )}
      </section>
      {captureState === "ready" && <div className="listening-strip"><span className={`mic-indicator ${voiceState}`} />{transcript || voiceMessage || (voiceState === "demo" ? "Offline Demo is playing a sample lesson" : "Listening… speak naturally in Hindi, English, or Hinglish")}</div>}
      <footer className="footnote"><span className="privacy-icon">◈</span> {desktopAvailable ? voiceState === "demo" ? "Offline Demo · no network calls" : "Your screen and voice are sent only to the providers you configured" : "Desktop capture becomes available in the Electron app"}</footer>
    </main>
  );
}
