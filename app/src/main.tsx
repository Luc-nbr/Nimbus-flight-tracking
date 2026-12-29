// First: it writes down what the rest does (lib/log).
import "./lib/log";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "@fontsource/poppins/400.css";
import "@fontsource/poppins/500.css";
import "@fontsource/poppins/600.css";
import "@fontsource-variable/jetbrains-mono";
import "./styles.css";
import { initAccent } from "./lib/accent";
// Records the path flown from startup on, whatever screen is open.
import "./lib/ownTrack";

initAccent();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
