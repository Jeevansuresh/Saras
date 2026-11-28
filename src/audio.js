// Hidden audio engine window.
//
// 1. Push-to-talk recording: captures the mic while Ctrl + Alt is held,
//    converts it to 16 kHz mono PCM16, and on release hands the main process
//    a WAV file to send to Sarvam speech-to-text.
// 2. Sarvam playback: plays a queue of audio chunks (long replies are split
//    into several text-to-speech requests) back to back.

// Sarvam's synchronous speech-to-text accepts clips under 30 seconds.
const maximumRecordingSeconds = 29;
const recordingSampleRate = 16000;
const samplesPerWorkletChunk = 800; // 50 ms chunks from pcmCaptureWorklet.js
const maximumRecordedChunks = (maximumRecordingSeconds * recordingSampleRate) / samplesPerWorkletChunk;

/** The current push-to-talk recording, or null. */
let activeRecordingSession = null;

function createRecordingSession(sessionId) {
  return {
    sessionId,
    mediaStream: null,
    audioContext: null,
    recordedPCM16Chunks: [],
    isFinishRequested: false,
    isCancelled: false,
  };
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
        recordingSession.recordedPCM16Chunks.push(new Int16Array(pcm16Buffer));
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

window.saras.on("recording-start", ({ sessionId }) => {
  if (activeRecordingSession) {
    activeRecordingSession.isCancelled = true;
    stopMicrophoneCapture(activeRecordingSession);
  }
  activeRecordingSession = createRecordingSession(sessionId);
  startMicrophoneCapture(activeRecordingSession);
});

window.saras.on("recording-finish", ({ sessionId }) => {
  const recordingSession = activeRecordingSession;
  if (recordingSession?.sessionId !== sessionId) return;
  recordingSession.isFinishRequested = true;

  // Keep the mic open a beat longer so the last syllable isn't clipped.
  setTimeout(() => {
    stopMicrophoneCapture(recordingSession);
    if (recordingSession.isCancelled) return;
    const recordedSeconds =
      (recordingSession.recordedPCM16Chunks.length * samplesPerWorkletChunk) / recordingSampleRate;
    window.saras.send("recording-complete", {
      sessionId,
      recordedSeconds,
      wavBytes: encodePCM16ChunksAsWAV(recordingSession.recordedPCM16Chunks),
    });
    activeRecordingSession = null;
  }, 250);
});

window.saras.on("recording-cancel", ({ sessionId }) => {
  const recordingSession = activeRecordingSession;
  if (recordingSession?.sessionId !== sessionId) return;
  recordingSession.isCancelled = true;
  stopMicrophoneCapture(recordingSession);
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

  const { audioBytes, mimeType, captionStart = 0, captionEnd = 0, turnId } = queuedAudioChunks.shift();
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
  audioElement.play().catch(playNextQueuedChunk);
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
