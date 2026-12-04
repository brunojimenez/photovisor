import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { logError } from "./api";
import { installQuickTip } from "./quickTip";
import "./editor/styles.css";
import "./styles.css";
import "./theme.generated.css";
import "./editor/brand.css";
import "./theme.css";

installQuickTip();

// lo que se le escapa a la interfaz también queda en el registro
window.addEventListener("error", (event) => logError(`ventana: ${event.message} @ ${event.filename}:${event.lineno}`));
window.addEventListener("unhandledrejection", (event) => {
  if (event.reason !== "cancelado") logError(`promesa: ${String(event.reason)}`);
});

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
