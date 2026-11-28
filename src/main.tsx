import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./ui/App";
import { TutorWhiteboard } from "./ui/TutorWhiteboard";
import { Settings } from "./ui/Settings";
import "./ui/styles.css";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {new URLSearchParams(window.location.search).get("mode") === "whiteboard" ? <TutorWhiteboard /> : new URLSearchParams(window.location.search).get("mode") === "settings" ? <Settings /> : <App />}
  </React.StrictMode>,
);
