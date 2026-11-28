/// <reference types="vite/client" />

interface Window {
  tutorBridge?: {
    close: () => void;
    openWhiteboard: () => void;
    closeWhiteboard: () => void;
    openSettings: () => void;
    closeSettings: () => void;
    setMousePassthrough: (ignored: boolean) => void;
    setWhiteboardMousePassthrough: (ignored: boolean) => void;
    reportWhiteboardReady: () => void;
    getScreenPermission: () => Promise<string>;
    getHotkeyLabel: () => Promise<string | null>;
    getSettings: () => Promise<{ mode: "demo" | "live"; model: string; sarvamKeySet: boolean; openAiKeySet: boolean }>;
    saveSettings: (settings: { mode: "demo" | "live"; model: string; sarvamKey: string; openAiKey: string }) => Promise<{ mode: "demo" | "live"; model: string; sarvamKeySet: boolean; openAiKeySet: boolean }>;
    getSettings: () => Promise<{ mode: "demo" | "live"; model: string; sarvamKeySet: boolean; openAiKeySet: boolean }>;
    saveSettings: (settings: { mode: "demo" | "live"; model: string; sarvamKey: string; openAiKey: string }) => Promise<{ mode: "demo" | "live"; model: string; sarvamKeySet: boolean; openAiKeySet: boolean }>;
    closeSettings: () => void;
    openScreenSettings: () => Promise<void>;
    startVoiceSession: (capture: ScreenCapture) => Promise<{ mode: "demo" | "live"; error?: string }>;
    stopVoiceSession: () => void;
    sendPcmAudioChunk: (audio: string) => void;
    reportTutorStepFinished: (index: number) => void;
    reportTutorPromptFinished: () => void;
    repeatTutorStep: () => void;
    seekTutorStep: (delta: number) => void;
    setTutorSpeed: (slower: boolean) => void;
    pauseTutorStep: () => void;
    resumeTutorStep: () => void;
    onVoiceState: (callback: (value: { state: string; message: string }) => void) => () => void;
    onVoiceTranscript: (callback: (value: { text: string; final: boolean }) => void) => () => void;
    onVoiceLanguage: (callback: (value: { language: string }) => void) => () => void;
    onDemoStart: (callback: (lesson: import("./ui/lessonData").TutorLesson) => void) => () => void;
    onTutorLesson: (callback: (lesson: import("./ui/lessonData").TutorLesson) => void) => () => void;
    onTutorStep: (callback: (value: { index: number; step: import("./ui/lessonData").TutorStep; audioBase64: string }) => void) => () => void;
    onTutorPrompt: (callback: (value: { text: string; audioBase64: string | null }) => void) => () => void;
    onTutorPause: (callback: (value: unknown) => void) => () => void;
    onTutorResume: (callback: (value: unknown) => void) => () => void;
    onPromptPause: (callback: (value: unknown) => void) => () => void;
    onPromptResume: (callback: (value: unknown) => void) => () => void;
    onScreenCaptured: (callback: (capture: ScreenCapture) => void) => () => void;
    onScreenCaptureError: (callback: (error: ScreenCaptureError) => void) => () => void;
  };
}

interface ScreenCapture {
  dataUrl: string;
  displayName: string;
  capturedAt: string;
}

interface ScreenCaptureError {
  message: string;
  permission: string;
}
