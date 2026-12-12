import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./ui/global.css";
import { applyTheme, readThemePref } from "./ui/theme";

// Apply the stored theme before the first paint.
applyTheme(readThemePref());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
