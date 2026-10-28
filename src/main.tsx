import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { error as logError } from "@tauri-apps/plugin-log";
import "@fontsource-variable/inter";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "./styles.css";
import App from "./App";
import Dock from "./Dock";

// Las dos ventanas cargan la misma página; el dock (modo trabajo) es transparente y muestra otra interfaz.
const label = getCurrentWindow().label;
const isDock = label === "dock";

// Los errores de la interfaz van al archivo de log (la versión instalada no tiene consola).
window.addEventListener("error", (e) => void logError(`[${label}] ${e.message} (${e.filename}:${e.lineno})`).catch(() => {}));
window.addEventListener("unhandledrejection", (e) => void logError(`[${label}] ${String(e.reason)}`).catch(() => {}));
if (isDock) document.documentElement.classList.add("dock");

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>{isDock ? <Dock /> : <App />}</React.StrictMode>,
);
