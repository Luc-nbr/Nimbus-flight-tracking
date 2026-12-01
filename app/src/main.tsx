import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "@fontsource-variable/lexend";
import "@fontsource-variable/geist-mono";
import "@fontsource-variable/lexend-exa";
import "./styles.css";
import { initAccent } from "./lib/accent";

initAccent();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
