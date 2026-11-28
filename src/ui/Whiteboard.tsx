import { useEffect, useRef, useState } from "react";

const lesson = [
  {
    title: "Start with the equation",
    line: "v = u + at",
    narration: "Start with the equation for final velocity: v equals u plus a times t.",
  },
  {
    title: "Substitute the known values",
    line: "v = 2 + (3 × 4)",
    narration: "Initial velocity is two metres per second. Acceleration is three metres per second squared, for four seconds. Substitute those values into the equation.",
  },
  {
    title: "Calculate the result",
    line: "v = 14 m/s",
    narration: "Three times four is twelve. Add the initial two, so the final velocity is fourteen metres per second.",
  },
];

type PlayerState = "idle" | "speaking" | "paused";

export function Whiteboard() {
  const [stepIndex, setStepIndex] = useState(-1);
  const [drawRun, setDrawRun] = useState(0);
  const [playerState, setPlayerState] = useState<PlayerState>("idle");
  const [slower, setSlower] = useState(false);
  const activeUtterance = useRef<SpeechSynthesisUtterance | null>(null);
  const advanceTimer = useRef<number | null>(null);
  const speakStepRef = useRef<(index: number) => void>(() => undefined);
  const slowerRef = useRef(slower);
  slowerRef.current = slower;

  useEffect(() => {
    return () => {
      if (advanceTimer.current !== null) window.clearTimeout(advanceTimer.current);
      window.speechSynthesis?.cancel();
    };
  }, []);

  speakStepRef.current = (index) => {
    if (index < 0 || index >= lesson.length) return;
    if (advanceTimer.current !== null) window.clearTimeout(advanceTimer.current);
    window.speechSynthesis?.cancel();
    setStepIndex(index);
    setDrawRun((run) => run + 1);
    setPlayerState("speaking");

    const utterance = new SpeechSynthesisUtterance(lesson[index].narration);
    const voices = window.speechSynthesis.getVoices();
    utterance.voice = voices.find((voice) => voice.lang.toLowerCase() === "en-in")
      ?? voices.find((voice) => voice.lang.toLowerCase().startsWith("en"))
      ?? null;
    utterance.lang = utterance.voice?.lang ?? "en-IN";
    utterance.rate = slowerRef.current ? 0.78 : 0.95;
    utterance.pitch = 1.04;
    activeUtterance.current = utterance;
    utterance.onstart = () => setPlayerState("speaking");
    utterance.onerror = (event) => {
      if (event.error !== "canceled" && event.error !== "interrupted") setPlayerState("idle");
    };
    utterance.onend = () => {
      if (index + 1 < lesson.length) {
        advanceTimer.current = window.setTimeout(() => speakStepRef.current(index + 1), 300);
      } else {
        setPlayerState("idle");
      }
    };
    window.speechSynthesis.speak(utterance);
  };

  function playOrResume() {
    if (playerState === "paused") {
      window.speechSynthesis?.resume();
      setPlayerState("speaking");
      return;
    }
    speakStepRef.current(stepIndex < 0 || stepIndex === lesson.length - 1 ? 0 : stepIndex);
  }

  function pause() {
    window.speechSynthesis?.pause();
    setPlayerState("paused");
  }

  function setSpeed() {
    const next = !slower;
    slowerRef.current = next;
    setSlower(next);
    if (playerState === "speaking") speakStepRef.current(Math.max(stepIndex, 0));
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

  const shownSteps = lesson.slice(0, Math.max(0, stepIndex + 1));
  const currentStep = stepIndex >= 0 ? lesson[stepIndex] : null;
  const drawingSeconds = currentStep
    ? Math.max(1.1, currentStep.narration.split(/\s+/).length * (slower ? 0.48 : 0.39))
    : 0;

  return (
    <main className="whiteboard-window" onPointerMove={onPointerMove}>
      <header className="board-toolbar">
        <div className="board-brand"><span className="brand-mark" aria-hidden="true"><span /></span><span className="board-brand-name">Wisprx <small>WHITEBOARD</small></span></div>
        <span className="board-sample-chip"><span /> Sample</span>
        <button className="close-button board-close" onClick={closeWhiteboard} aria-label="Close whiteboard" title="Close whiteboard">×</button>
      </header>

      <section className="board-content" aria-live="polite">
        <div className="board-heading"><div><span className="board-eyebrow">PHYSICS · MOTION</span><h1>Find the final velocity</h1></div><span className="step-count">{stepIndex < 0 ? "Ready" : `Step ${stepIndex + 1} of ${lesson.length}`}</span></div>
        <div className="board-paper">
          <div className="paper-ruling" aria-hidden="true" />
          {shownSteps.length === 0 ? (
            <div className="board-welcome"><span className="pen-icon">✎</span><strong>Whiteboard ready</strong><p>Play the sample to see each line appear with its spoken explanation.</p></div>
          ) : shownSteps.map((step, index) => (
            <article className={`board-step ${index === stepIndex ? "active" : "complete"}`} key={`${step.title}-${index === stepIndex ? drawRun : 0}`}>
              <span className="step-number">{index + 1}</span>
              <div className="step-body">
                <h2>{step.title}</h2>
                <div className={`write-line ${index === stepIndex && playerState !== "idle" ? "drawing" : "drawn"} ${playerState === "paused" && index === stepIndex ? "paused" : ""}`} style={{ "--draw-duration": index === stepIndex ? `${drawingSeconds}s` : "0s" } as React.CSSProperties}>{step.line}</div>
              </div>
              {index < stepIndex && <span className="step-check" aria-label="Complete">✓</span>}
            </article>
          ))}
        </div>

        <div className={`subtitle-panel ${playerState === "speaking" ? "speaking" : ""}`}>
          <span className="subtitle-label"><span className="sound-bars"><i /><i /><i /></span>{playerState === "speaking" ? "EXPLAINING" : playerState === "paused" ? "PAUSED" : "SPOKEN STEP"}</span>
          <p>{currentStep ? currentStep.narration : "The spoken line will appear here as the sample plays."}</p>
        </div>
      </section>

      <footer className="player-controls">
        <div className="player-progress" aria-label={`Step ${Math.max(0, stepIndex + 1)} of ${lesson.length}`}><span style={{ width: `${Math.max(0, (stepIndex + 1) / lesson.length) * 100}%` }} /></div>
        <div className="controls-row">
          <span className="player-caption">{playerState === "speaking" ? "Audio and writing in sync" : playerState === "paused" ? "Playback paused" : "Sample step player"}</span>
          <div className="control-buttons">
            <button className="player-button secondary" onClick={() => speakStepRef.current(Math.max(0, stepIndex - 1))} title="Go back one step" aria-label="Go back one step">‹</button>
            <button className="player-button play-button" onClick={playerState === "speaking" ? pause : playOrResume} title={playerState === "speaking" ? "Pause" : playerState === "paused" ? "Resume" : "Play sample"} aria-label={playerState === "speaking" ? "Pause" : playerState === "paused" ? "Resume" : "Play sample"}>{playerState === "speaking" ? "Ⅱ" : playerState === "paused" ? "▶" : "▶"}</button>
            <button className={`player-button secondary ${slower ? "selected" : ""}`} onClick={setSpeed} title="Toggle slower speech" aria-label="Toggle slower speech">½×</button>
            <button className="player-button secondary" onClick={() => speakStepRef.current(stepIndex < 0 ? 0 : stepIndex)} title="Repeat this step" aria-label="Repeat this step">↻</button>
            <button className="player-button secondary" onClick={() => speakStepRef.current(Math.min(lesson.length - 1, stepIndex + 1))} title="Skip to next step" aria-label="Skip to next step">›</button>
          </div>
        </div>
        <div className="keyboard-hint">The sample uses your device’s speech voice</div>
      </footer>
    </main>
  );
}
