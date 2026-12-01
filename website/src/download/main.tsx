import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../styles.css";
import { Download } from "./Download";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Download />
  </StrictMode>,
);
