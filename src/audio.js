// Hidden audio engine window.
//
// 1. Push-to-talk recording: captures the mic while Ctrl + Alt is held and
//    converts it to 16 kHz mono PCM16. While recording it streams the audio
//    to Sarvam real-time speech-to-text (through the Worker), so the
//    transcript is ready right after release. It also keeps a WAV copy, which
//    the main process uploads instead if the live transcript doesn't arrive.
// 2. Sarvam playback: plays a queue of audio chunks (long replies are split
//    into several text-to-speech requests) back to back.

// Sarvam's synchronous speech-to-text accepts clips under 30 seconds.
const maximumRecordingSeconds = 29;
const recordingSampleRate = 16000;
const samplesPerWorkletChunk = 800; // 50 ms chunks from pcmCaptureWorklet.js
const maximumRecordedChunks = (maximumRecordingSeconds * recordingSampleRate) / samplesPerWorkletChunk;

/** The current push-to-talk recording, or null. */
let activeRecordingSession = null;

// How long to wait after release for Sarvam's final live transcript before
// falling back to uploading the WAV.
const liveTranscriptTimeoutMs = 2500;
// Send about 100 ms of audio per WebSocket message (Sarvam's recommendation).
const workletChunksPerLiveFrame = 2;

function createRecordingSession(sessionId) {
  return {
    sessionId,
    mediaStream: null,
    audioContext: null,
    recordedPCM16Chunks: [],
    isFinishRequested: false,
    isCancelled: false,
    live: null,
  };
}

// MARK: - Live Transcription (Sarvam real-time speech-to-text via the Worker)

function base64FromPCM16Chunks(pcm16Chunks) {
  const totalSampleCount = pcm16Chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const bytes = new Uint8Array(totalSampleCount * 2);
  let byteOffset = 0;
  for (const chunk of pcm16Chunks) {
    bytes.set(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength), byteOffset);
    byteOffset += chunk.byteLength;
  }
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

/**
 * Opens the live transcription socket. Audio captured before the socket is
 * open is buffered and sent as soon as it opens.
 */
function startLiveTranscription(liveTranscriptionURL) {
  const live = {
    socket: null,
    isOpen: false,
    hasFailed: false,
    unsentChunks: [],
    finalTranscriptParts: [],
    resolveFinal: null,
  };
  try {
    live.socket = new WebSocket(liveTranscriptionURL);
  } catch (error) {
    console.warn("live transcription unavailable:", error.message);
    live.hasFailed = true;
    return live;
  }
  live.socket.onopen = () => {
    live.isOpen = true;
    live.socket.send(JSON.stringify({ event: "speech_start" }));
    flushLiveAudio(live);
  };
  live.socket.onmessage = (messageEvent) => {
    let message;
    try {
      message = JSON.parse(messageEvent.data);
    } catch {
      return;
    }
    if (message.event === "transcript.final") {
      if (message.text) live.finalTranscriptParts.push(message.text);
      live.resolveFinal?.(live.finalTranscriptParts.join(" ").trim());
    } else if (message.event === "error") {
      console.warn("live transcription error:", message.code, message.message);
      if (message.is_fatal) failLiveTranscription(live);
    }
  };
  live.socket.onerror = () => failLiveTranscription(live);
  live.socket.onclose = () => {
    live.isOpen = false;
    // Closed before a final transcript arrived: the WAV upload takes over.
    live.resolveFinal?.(null);
  };
  return live;
}

function failLiveTranscription(live) {
  live.hasFailed = true;
  live.resolveFinal?.(null);
}

/** Sends buffered audio in ~100 ms frames (everything, when force is true). */
function flushLiveAudio(live, force = false) {
  if (!live || !live.isOpen || live.hasFailed) return;
  while (live.unsentChunks.length >= workletChunksPerLiveFrame ||
         (force && live.unsentChunks.length > 0)) {
    const frameChunks = live.unsentChunks.splice(0, workletChunksPerLiveFrame);
    try {
      live.socket.send(JSON.stringify({ event: "audio_input", audio: base64FromPCM16Chunks(frameChunks) }));
    } catch {
      failLiveTranscription(live);
      return;
    }
  }
}

/** Ends the utterance and waits for the final transcript (null on failure). */
function finishLiveTranscription(live) {
  if (!live || live.hasFailed || !live.socket) return Promise.resolve(null);
  return new Promise((resolve) => {
    let isSettled = false;
    let timeoutTimer = null;
    const settle = (transcript) => {
      if (isSettled) return;
      isSettled = true;
      clearTimeout(timeoutTimer);
      live.resolveFinal = null;
      closeLiveTranscription(live);
      resolve(transcript);
    };
    timeoutTimer = setTimeout(() => settle(null), liveTranscriptTimeoutMs);
    live.resolveFinal = settle;
    const sendEndOfSpeech = () => {
      flushLiveAudio(live, true);
      try {
        live.socket.send(JSON.stringify({ event: "speech_end" }));
      } catch {
        settle(null);
      }
    };
    if (live.isOpen) sendEndOfSpeech();
    else if (live.socket.readyState === WebSocket.CONNECTING) {
      live.socket.addEventListener("open", sendEndOfSpeech, { once: true });
    } else settle(null);
  });
}

function closeLiveTranscription(live) {
  if (!live?.socket) return;
  try {
    if (live.socket.readyState === WebSocket.OPEN) live.socket.send(JSON.stringify({ event: "end" }));
    live.socket.close(1000, "done");
  } catch {
    // Already closed.
  }
}

// MARK: - Microphone

async function startMicrophoneCapture(recordingSession) {
  try {
    const mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    if (recordingSession.isCancelled || recordingSession.isFinishRequested) {
      mediaStream.getTracks().forEach((track) => track.stop());
      return;
    }
    recordingSession.mediaStream = mediaStream;

    const audioContext = new AudioContext();
    recordingSession.audioContext = audioContext;
    await audioContext.audioWorklet.addModule("pcmCaptureWorklet.js");
    // The session may have been cancelled (and this context closed) while the module loaded.
    if (recordingSession.isCancelled || audioContext.state === "closed") return;

    const microphoneSourceNode = audioContext.createMediaStreamSource(mediaStream);
    const pcmCaptureNode = new AudioWorkletNode(audioContext, "pcm-capture-processor");
    pcmCaptureNode.port.onmessage = (messageEvent) => {
      const { pcm16Buffer, level } = messageEvent.data;
      window.saras.send("audio-level", level);
      if (recordingSession.recordedPCM16Chunks.length < maximumRecordedChunks) {
        const pcm16Chunk = new Int16Array(pcm16Buffer);
        recordingSession.recordedPCM16Chunks.push(pcm16Chunk);
        if (recordingSession.live && !recordingSession.live.hasFailed) {
          recordingSession.live.unsentChunks.push(pcm16Chunk);
          flushLiveAudio(recordingSession.live);
        }
      }
    };
    microphoneSourceNode.connect(pcmCaptureNode);
  } catch (error) {
    window.saras.send("recording-error", {
      sessionId: recordingSession.sessionId,
      message: `microphone unavailable: ${error.message}`,
    });
  }
}

function stopMicrophoneCapture(recordingSession) {
  recordingSession.mediaStream?.getTracks().forEach((track) => track.stop());
  recordingSession.mediaStream = null;
  recordingSession.audioContext?.close().catch(() => {});
  recordingSession.audioContext = null;
  window.saras.send("audio-level", 0);
}

// MARK: - WAV Encoding

/** Wraps 16 kHz mono PCM16 samples in a minimal 44-byte WAV header. */
function encodePCM16ChunksAsWAV(pcm16Chunks) {
  const totalSampleCount = pcm16Chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const dataByteLength = totalSampleCount * 2;
  const wavBytes = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(wavBytes);

  const writeASCII = (offset, text) => {
    for (let index = 0; index < text.length; index++) view.setUint8(offset + index, text.charCodeAt(index));
  };

  writeASCII(0, "RIFF");
  view.setUint32(4, 36 + dataByteLength, true);
  writeASCII(8, "WAVE");
  writeASCII(12, "fmt ");
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, recordingSampleRate, true);
  view.setUint32(28, recordingSampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeASCII(36, "data");
  view.setUint32(40, dataByteLength, true);

  let byteOffset = 44;
  for (const chunk of pcm16Chunks) {
    new Int16Array(wavBytes, byteOffset, chunk.length).set(chunk);
    byteOffset += chunk.length * 2;
  }
  return new Uint8Array(wavBytes);
}

// MARK: - Messages From Main

window.saras.on("recording-start", ({ sessionId, liveTranscriptionURL }) => {
  if (activeRecordingSession) {
    activeRecordingSession.isCancelled = true;
    stopMicrophoneCapture(activeRecordingSession);
    closeLiveTranscription(activeRecordingSession.live);
  }
  activeRecordingSession = createRecordingSession(sessionId);
  if (liveTranscriptionURL) activeRecordingSession.live = startLiveTranscription(liveTranscriptionURL);
  startMicrophoneCapture(activeRecordingSession);
});

window.saras.on("recording-finish", ({ sessionId }) => {
  const recordingSession = activeRecordingSession;
  if (recordingSession?.sessionId !== sessionId) return;
  recordingSession.isFinishRequested = true;

  // Keep the mic open a beat longer so the last syllable isn't clipped.
  setTimeout(async () => {
    stopMicrophoneCapture(recordingSession);
    if (recordingSession.isCancelled) {
      closeLiveTranscription(recordingSession.live);
      return;
    }
    const recordedSeconds =
      (recordingSession.recordedPCM16Chunks.length * samplesPerWorkletChunk) / recordingSampleRate;
    // Accidental taps never reach speech-to-text, so don't wait on them.
    let liveTranscript = null;
    if (recordedSeconds < 0.4) closeLiveTranscription(recordingSession.live);
    else liveTranscript = await finishLiveTranscription(recordingSession.live);
    if (recordingSession.isCancelled) return;
    window.saras.send("recording-complete", {
      sessionId,
      recordedSeconds,
      liveTranscript,
      wavBytes: encodePCM16ChunksAsWAV(recordingSession.recordedPCM16Chunks),
    });
    if (activeRecordingSession === recordingSession) activeRecordingSession = null;
  }, 250);
});

window.saras.on("recording-cancel", ({ sessionId }) => {
  const recordingSession = activeRecordingSession;
  if (recordingSession?.sessionId !== sessionId) return;
  recordingSession.isCancelled = true;
  stopMicrophoneCapture(recordingSession);
  closeLiveTranscription(recordingSession.live);
  activeRecordingSession = null;
});

// MARK: - Sarvam Playback Queue
//
// The main process sends the first chunk with "tts-play" (which resets the
// queue), later chunks with "tts-enqueue", and "tts-input-complete" once no
// more chunks are coming. "tts-ended" is reported only when the last queued
// chunk has finished playing.

let queuedAudioChunks = [];
let isMoreAudioComing = false;
let currentAudioElement = null;
let currentAudioObjectURL = null;
let hasReportedPlaybackStart = false;
let currentQueueTurnId = null;
let pauseTimer = null;

function releaseCurrentAudio() {
  if (currentAudioElement) {
    currentAudioElement.onended = null;
    currentAudioElement.onerror = null;
    currentAudioElement.pause();
    currentAudioElement = null;
  }
  if (currentAudioObjectURL) {
    URL.revokeObjectURL(currentAudioObjectURL);
    currentAudioObjectURL = null;
  }
}

function stopTextToSpeechPlayback() {
  clearTimeout(pauseTimer);
  pauseTimer = null;
  releaseCurrentAudio();
  queuedAudioChunks = [];
  isMoreAudioComing = false;
}

function playNextQueuedChunk() {
  releaseCurrentAudio();

  if (queuedAudioChunks.length === 0) {
    if (!isMoreAudioComing) {
      window.saras.send("tts-ended", { turnId: currentQueueTurnId });
      currentQueueTurnId = null;
    }
    return;
  }

  const { audioBytes, mimeType, captionStart = 0, captionEnd = 0, turnId, pauseBeforeMs = 0 } = queuedAudioChunks.shift();
  currentAudioObjectURL = URL.createObjectURL(new Blob([audioBytes], { type: mimeType }));
  const audioElement = new Audio(currentAudioObjectURL);
  currentAudioElement = audioElement;
  let playbackStartedAt = 0;
  let lastCaptionUpdateAt = 0;

  const reportCaptionProgress = (isComplete = false) => {
    if (captionEnd <= captionStart) return;
    const now = Date.now();
    if (!isComplete && now - lastCaptionUpdateAt < 70) return;
    lastCaptionUpdateAt = now;
    const estimatedDuration = Math.max(1000, (captionEnd - captionStart) * 70);
    const duration = Number.isFinite(audioElement.duration) && audioElement.duration > 0
      ? audioElement.duration * 1000
      : estimatedDuration;
    const elapsed = Number.isFinite(audioElement.currentTime) && audioElement.currentTime > 0
      ? audioElement.currentTime * 1000
      : now - playbackStartedAt;
    const progress = isComplete ? 1 : Math.min(1, elapsed / duration);
    window.saras.send("tts-caption-progress", {
      turnId,
      visibleCharacters: Math.floor(captionStart + (captionEnd - captionStart) * progress),
    });
  };

  audioElement.onplaying = () => {
    if (!playbackStartedAt) playbackStartedAt = Date.now();
    if (!hasReportedPlaybackStart) {
      hasReportedPlaybackStart = true;
      window.saras.send("tts-started", { turnId });
    }
  };
  audioElement.ontimeupdate = () => reportCaptionProgress();
  audioElement.onended = () => {
    reportCaptionProgress(true);
    playNextQueuedChunk();
  };
  audioElement.onerror = playNextQueuedChunk;
  // A short silence before a new board step, so the last step can sink in.
  if (pauseBeforeMs > 0) {
    pauseTimer = setTimeout(() => {
      pauseTimer = null;
      if (currentAudioElement === audioElement) audioElement.play().catch(playNextQueuedChunk);
    }, Math.min(3000, pauseBeforeMs));
  } else audioElement.play().catch(playNextQueuedChunk);
}

window.saras.on("tts-play", (audioChunk) => {
  stopTextToSpeechPlayback();
  hasReportedPlaybackStart = false;
  isMoreAudioComing = true;
  currentQueueTurnId = audioChunk.turnId;
  queuedAudioChunks.push(audioChunk);
  playNextQueuedChunk();
});

window.saras.on("tts-enqueue", (audioChunk) => {
  queuedAudioChunks.push(audioChunk);
  // Playback stalled waiting for this chunk: resume.
  if (!currentAudioElement) playNextQueuedChunk();
});

window.saras.on("tts-input-complete", () => {
  isMoreAudioComing = false;
  if (!currentAudioElement && queuedAudioChunks.length === 0) {
    window.saras.send("tts-ended", { turnId: currentQueueTurnId });
    currentQueueTurnId = null;
  }
});

window.saras.on("tts-stop", stopTextToSpeechPlayback);
