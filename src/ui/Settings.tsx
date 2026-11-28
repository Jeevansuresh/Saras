import { useEffect, useState } from "react";

interface SettingsData {
  mode: "demo" | "live";
  model: string;
  sarvamKeySet: boolean;
  openAiKeySet: boolean;
}

const defaults: SettingsData = { mode: "demo", model: "gpt-4.1-mini", sarvamKeySet: false, openAiKeySet: false };

export function Settings() {
  const [settings, setSettings] = useState(defaults);
  const [sarvamKey, setSarvamKey] = useState("");
  const [openAiKey, setOpenAiKey] = useState("");
  const [message, setMessage] = useState("");
  const bridge = window.tutorBridge;

  useEffect(() => {
    void bridge?.getSettings().then((next) => setSettings({ ...defaults, ...next }));
  }, []);

  async function save() {
    if (!bridge) {
      setMessage("Open Settings in the Electron app to save provider keys.");
      return;
    }
    try {
      const next = await bridge.saveSettings({ mode: settings.mode, model: settings.model, sarvamKey, openAiKey });
      setSettings({ ...defaults, ...next });
      setSarvamKey("");
      setOpenAiKey("");
      setMessage("Saved securely. Keys stay on this device.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not save settings.");
    }
  }

  return (
    <main className="settings-window">
      <header className="settings-header">
        <div className="settings-brand"><span className="brand-mark"><span /></span><div><strong>Wisprx Settings</strong><small>Voice and provider setup</small></div></div>
        <button className="close-button" onClick={() => bridge?.closeSettings()} aria-label="Close settings">×</button>
      </header>
      <section className="settings-body">
        <div className="settings-section">
          <span className="settings-kicker">EXPERIENCE</span>
          <h1>Choose a mode</h1>
          <div className="mode-options">
            <button className={`mode-option ${settings.mode === "demo" ? "selected" : ""}`} onClick={() => setSettings({ ...settings, mode: "demo" })}><strong>Offline Demo</strong><span>Runs locally with a built-in sample lesson. No network calls.</span></button>
            <button className={`mode-option ${settings.mode === "live" ? "selected" : ""}`} onClick={() => setSettings({ ...settings, mode: "live" })}><strong>Live Tutor</strong><span>Uses Sarvam speech and OpenAI vision. Provider usage may be billed.</span></button>
          </div>
        </div>

        <div className="settings-section">
          <span className="settings-kicker">LIVE PROVIDERS</span>
          <h2>Connect your API keys</h2>
          <label className="key-field"><span>Sarvam API key <small>{settings.sarvamKeySet ? "Saved" : "Not set"}</small></span><input type="password" autoComplete="new-password" value={sarvamKey} onChange={(event) => setSarvamKey(event.target.value)} placeholder={settings.sarvamKeySet ? "Saved · paste to replace" : "Paste Sarvam key"} /></label>
          <label className="key-field"><span>OpenAI API key <small>{settings.openAiKeySet ? "Saved" : "Not set"}</small></span><input type="password" autoComplete="new-password" value={openAiKey} onChange={(event) => setOpenAiKey(event.target.value)} placeholder={settings.openAiKeySet ? "Saved · paste to replace" : "Paste OpenAI key"} /></label>
          <label className="key-field model-field"><span>Vision model</span><input value={settings.model} onChange={(event) => setSettings({ ...settings, model: event.target.value })} /></label>
          <p className="settings-privacy">Keys are encrypted with the operating system’s secure storage and never returned to the renderer.</p>
        </div>
      </section>
      <footer className="settings-footer"><span role="status">{message}</span><button className="save-settings" onClick={() => void save()}>Save settings</button></footer>
    </main>
  );
}
