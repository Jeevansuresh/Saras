import { useEffect, useRef, useState } from "react";
import { sampleLesson, type TutorLesson } from "./lessonData";

type PlayerState = "idle" | "speaking" | "paused";
type AudioKind = "step" | "prompt" | null;

export function TutorWhiteboard() {
  const [lesson, setLesson] = useState<TutorLesson>(sampleLesson);
  const lessonRef = useRef(lesson);
  lessonRef.current = lesson;
  const [mode, setMode] = useState<"sample" | "demo" | "live">("sample");
  const [stepIndex, setStepIndex] = useState(-1);
  const [drawRun, setDrawRun] = useState(0);
  const [playerState, setPlayerState] = useState<PlayerState>("idle");
  const [slower, setSlower] = useState(false);
  const [localVoiceMessage, setLocalVoiceMessage] = useState("");
  const [promptText, setPromptText] = useState("");
  const [audioSource, setAudioSource] = useState("");
  const [voiceState, setVoiceState] = useState("idle");
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioKind = useRef<AudioKind>(null);
  const currentIndexRef = useRef(-1);
  const timerRef = useRef<number | null>(null);
  const speakOfflineRef = useRef<(index: number) => void>(() => undefined);
  const slowerRef = useRef(slower);
  slowerRef.current = slower;

  function getLocalVoices(): Promise<SpeechSynthesisVoice[]> {
    const voices = window.speechSynthesis.getVoices().filter((voice) => voice.localService);
    if (voices.length) return Promise.resolve(voices);
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        window.speechSynthesis.removeEventListener("voiceschanged", finish);
        resolve(window.speechSynthesis.getVoices().filter((voice) => voice.localService));
      };
      window.speechSynthesis.addEventListener("voiceschanged", finish, { once: true });
      window.setTimeout(finish, 900);
    });
  }

  function finishOfflineStep(index: number) {
    if (index + 1 < lessonRef.current.steps.length) {
      timerRef.current = window.setTimeout(() => speakOfflineRef.current(index + 1), 320);
    } else {
      setPlayerState("idle");
      const check = lessonRef.current.checkQuestion;
      if (check) {
        setPromptText(check);
        speakOfflinePrompt(check, lessonRef.current.language);
      }
    }
  }

  function speakOfflinePrompt(text: string, language: string) {
    void getLocalVoices().then((voices) => {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = language === "hinglish" ? "hi-IN" : language || "en-IN";
      utterance.voice = voices.find((voice) => voice.lang.toLowerCase() === utterance.lang.toLowerCase())
        ?? voices.find((voice) => voice.lang.toLowerCase().startsWith(utterance.lang.slice(0, 2)))
        ?? voices[0]
        ?? null;
      if (!utterance.voice) {
        setLocalVoiceMessage("No local speech voice is installed. The demo remains offline; subtitles and drawing still work.");
        return;
      }
      utterance.rate = slowerRef.current ? 0.78 : 0.95;
      window.speechSynthesis.speak(utterance);
    });
  }

  speakOfflineRef.current = async (index) => {
    if (index < 0 || index >= lessonRef.current.steps.length) return;
    window.speechSynthesis.cancel();
    const step = lessonRef.current.steps[index];
    currentIndexRef.current = index;
    setStepIndex(index);
    setDrawRun((run) => run + 1);
    setPlayerState("speaking");
    setPromptText(step.narration);
    setLocalVoiceMessage("");
    const voices = await getLocalVoices();
    if (currentIndexRef.current !== index) return;
    const utterance = new SpeechSynthesisUtterance(step.narration);
    utterance.lang = lessonRef.current.language === "hinglish" ? "hi-IN" : lessonRef.current.language || "en-IN";
    utterance.voice = voices.find((voice) => voice.lang.toLowerCase() === utterance.lang.toLowerCase())
      ?? voices.find((voice) => voice.lang.toLowerCase().startsWith(utterance.lang.slice(0, 2)))
      ?? voices[0]
      ?? null;
    if (!utterance.voice) {
      setLocalVoiceMessage("No local speech voice is installed. The demo remains offline; subtitles and drawing still work.");
      timerRef.current = window.setTimeout(() => finishOfflineStep(index), Math.max(2500, step.narration.length * 55));
      return;
    }
    utterance.rate = slowerRef.current ? 0.78 : 0.95;
    utterance.pitch = 1.05;
    utterance.onend = () => finishOfflineStep(index);
    utterance.onerror = (event) => {
      if (event.error !== "canceled" && event.error !== "interrupted") setPlayerState("idle");
    };
    window.speechSynthesis.speak(utterance);
  };

  useEffect(() => {
    const bridge = window.tutorBridge;
    if (!bridge) return;
    const offDemo = bridge.onDemoStart((next) => {
      setLesson(next);
      lessonRef.current = next;
      setMode("demo");
      setStepIndex(-1);
      currentIndexRef.current = -1;
      setPromptText("Offline sample lesson · no screen or voice data is sent online.");
      timerRef.current = window.setTimeout(() => speakOfflineRef.current(0), 180);
    });
    const offLesson = bridge.onTutorLesson((next) => {
      setLesson(next);
      lessonRef.current = next;
      setMode("live");
      setStepIndex(-1);
      currentIndexRef.current = -1;
      setPromptText("");
      setPlayerState("idle");
      window.speechSynthesis.cancel();
    });
    const offStep = bridge.onTutorStep((payload) => {
      audioKind.current = "step";
      currentIndexRef.current = payload.index;
      setStepIndex(payload.index);
      setDrawRun((run) => run + 1);
      setPromptText(payload.step.narration);
      setPlayerState("idle");
      setAudioSource(`data:audio/mpeg;base64,${payload.audioBase64}`);
    });
    const offPrompt = bridge.onTutorPrompt((payload) => {
      audioKind.current = "prompt";
      setPromptText(payload.text);
      setAudioSource(payload.audioBase64 ? `data:audio/mpeg;base64,${payload.audioBase64}` : "");
      if (!payload.audioBase64) speakOfflinePrompt(payload.text, lessonRef.current.language);
      setPlayerState("speaking");
    });
    const offPause = bridge.onTutorPause(() => {
      audioRef.current?.pause();
      window.speechSynthesis.pause();
      setPlayerState("paused");
    });
    const offResume = bridge.onTutorResume(() => {
      if (audioRef.current?.src) void audioRef.current.play().catch(() => undefined);
      window.speechSynthesis.resume();
      setPlayerState("speaking");
    });
    const offPromptPause = bridge.onPromptPause(() => {
      audioRef.current?.pause();
      window.speechSynthesis.pause();
      setPlayerState("paused");
    });
    const offPromptResume = bridge.onPromptResume(() => {
      if (audioRef.current?.src) void audioRef.current.play().catch(() => undefined);
      window.speechSynthesis.resume();
      setPlayerState("speaking");
    });
    const offState = bridge.onVoiceState((next) => setVoiceState(next.state));
    bridge.reportWhiteboardReady();
    return () => {
      offDemo(); offLesson(); offStep(); offPrompt(); offPause(); offResume(); offPromptPause(); offPromptResume(); offState();
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      window.speechSynthesis.cancel();
      audioRef.current?.pause();
    };
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !audioSource) return;
    audio.src = audioSource;
    audio.currentTime = 0;
    void audio.play().catch(() => setPlayerState("paused"));
  }, [audioSource]);

  function onAudioEnded() {
    setPlayerState("idle");
    if (audioKind.current === "step") window.tutorBridge?.reportTutorStepFinished(currentIndexRef.current);
    else if (audioKind.current === "prompt") window.tutorBridge?.reportTutorPromptFinished();
    audioKind.current = null;
  }

  function playOrResume() {
    if (playerState === "paused") {
      if (mode === "live" && audioRef.current?.src) {
        void audioRef.current.play().catch(() => undefined);
        window.tutorBridge?.resumeTutorStep();
      } else window.speechSynthesis.resume();
      setPlayerState("speaking");
      return;
    }
    const index = stepIndex < 0 || stepIndex >= lesson.steps.length - 1 ? 0 : stepIndex;
    if (mode === "live") window.tutorBridge?.repeatTutorStep();
    else speakOfflineRef.current(index);
  }

  function pause() {
    if (mode === "live") {
      audioRef.current?.pause();
      window.tutorBridge?.pauseTutorStep();
    } else window.speechSynthesis.pause();
    setPlayerState("paused");
  }

  function setSpeed() {
    const next = !slower;
    slowerRef.current = next;
    setSlower(next);
    if (mode === "live") window.tutorBridge?.setTutorSpeed(next);
    else if (playerState === "speaking") speakOfflineRef.current(Math.max(0, stepIndex));
  }

  function seek(delta: number) {
    if (mode === "live") window.tutorBridge?.seekTutorStep(delta);
    else speakOfflineRef.current(Math.max(0, Math.min(lesson.steps.length - 1, stepIndex + delta)));
  }

  function repeat() {
    if (mode === "live") window.tutorBridge?.repeatTutorStep();
    else speakOfflineRef.current(Math.max(0, stepIndex));
  }

  function onPointerMove(event: React.PointerEvent<HTMLElement>) {
    if (!window.tutorBridge) return;
    const target = event.target as HTMLElement;
    const interactive = Boolean(target.closest(".board-toolbar, .player-controls"));
    window.tutorBridge.setWhiteboardMousePassthrough(!interactive);
  }

  function closeWhiteboard() {
    if (window.tutorBridge) window.tutorBridge.closeWhiteboard();
    else window.location.search = "";
  }

  const shownSteps = lesson.steps.slice(0, Math.max(0, stepIndex + 1));
  const currentStep = stepIndex >= 0 ? lesson.steps[stepIndex] : null;
  const drawingSeconds = currentStep ? Math.max(1.1, currentStep.narration.split(/\s+/).length * (slower ? 0.48 : 0.39)) : 0;

  return (
    <main className="whiteboard-window" onPointerMove={onPointerMove}>
      <audio ref={audioRef} onPlay={() => setPlayerState("speaking")} onEnded={onAudioEnded} />
      <header className="board-toolbar">
        <div className="board-brand"><span className="brand-mark" aria-hidden="true"><span /></span><span className="board-brand-name">Wisprx <small>WHITEBOARD</small></span></div>
        <span className={`board-sample-chip ${mode}`}><span />{mode === "live" ? "Live Tutor" : mode === "demo" ? "Offline Demo" : "Sample"}</span>
        <button className="close-button board-close" onClick={closeWhiteboard} aria-label="Close whiteboard" title="Close whiteboard">×</button>
      </header>

      <section className="board-content" aria-live="polite">
        <div className="board-heading"><div><span className="board-eyebrow">{lesson.topic}</span><h1>{lesson.title}</h1></div><span className="step-count">{stepIndex < 0 ? voiceState === "thinking" ? "Thinking" : "Ready" : `Step ${stepIndex + 1} of ${lesson.steps.length}`}</span></div>
        <div className="board-paper">
          <div className="paper-ruling" aria-hidden="true" />
          {shownSteps.length === 0 ? (
            <div className="board-welcome"><span className="pen-icon">✎</span><strong>{mode === "live" ? "Waiting for your question" : "Whiteboard ready"}</strong><p>{mode === "live" ? "Ask about anything on the captured screen." : "Play the sample to see each line appear with its spoken explanation."}</p></div>
          ) : shownSteps.map((step, index) => (
            <article className={`board-step ${index === stepIndex ? "active" : "complete"}`} key={`${step.title}-${index === stepIndex ? drawRun : 0}`}>
              <span className="step-number">{index + 1}</span>
              <div className="step-body"><h2>{step.title}</h2><div className={`write-line ${index === stepIndex && playerState !== "idle" ? "drawing" : "drawn"} ${playerState === "paused" && index === stepIndex ? "paused" : ""}`} style={{ "--draw-duration": index === stepIndex ? `${drawingSeconds}s` : "0s" } as React.CSSProperties}>{step.line}</div></div>
              {index < stepIndex && <span className="step-check" aria-label="Complete">✓</span>}
            </article>
          ))}
        </div>

        <div className={`subtitle-panel ${playerState === "speaking" ? "speaking" : ""}`}>
          <span className="subtitle-label"><span className="sound-bars"><i /><i /><i /></span>{playerState === "speaking" ? "EXPLAINING" : playerState === "paused" ? "PAUSED" : mode === "demo" ? "OFFLINE SAMPLE" : "SPOKEN STEP"}</span>
          <p>{promptText || currentStep?.narration || "The spoken line will appear here as the sample plays."}</p>
          {localVoiceMessage && <p className="local-voice-message">{localVoiceMessage}</p>}
        </div>
      </section>

      <footer className="player-controls">
        <div className="player-progress" aria-label={`Step ${Math.max(0, stepIndex + 1)} of ${lesson.steps.length}`}><span style={{ width: `${Math.max(0, (stepIndex + 1) / lesson.steps.length) * 100}%` }} /></div>
        <div className="controls-row">
          <span className="player-caption">{playerState === "speaking" ? "Audio and writing in sync" : playerState === "paused" ? "Playback paused" : mode === "live" ? "Live lesson · voice controls" : "Sample step player"}</span>
          <div className="control-buttons">
            <button className="player-button secondary" onClick={() => seek(-1)} title="Go back one step" aria-label="Go back one step">‹</button>
            <button className="player-button play-button" onClick={playerState === "speaking" ? pause : playOrResume} title={playerState === "speaking" ? "Pause" : playerState === "paused" ? "Resume" : "Play"} aria-label={playerState === "speaking" ? "Pause" : playerState === "paused" ? "Resume" : "Play"}>{playerState === "speaking" ? "Ⅱ" : "▶"}</button>
            <button className={`player-button secondary ${slower ? "selected" : ""}`} onClick={setSpeed} title="Toggle slower speech" aria-label="Toggle slower speech">½×</button>
            <button className="player-button secondary" onClick={repeat} title="Repeat this step" aria-label="Repeat this step">↻</button>
            <button className="player-button secondary" onClick={() => seek(1)} title="Skip to next step" aria-label="Skip to next step">›</button>
          </div>
        </div>
        <div className="keyboard-hint">{mode === "demo" ? "Local device voice · no internet required" : mode === "live" ? "Listening for questions and interruptions" : "The sample uses your device’s speech voice"}</div>
      </footer>
    </main>
  );
}
