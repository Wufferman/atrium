import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { ToastHost } from "./toast.js";
import { ProgressBar } from "./ui.js";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* Outside App, so they also show on the sign-in and setup pages. */}
    <ProgressBar />
    <App />
    <ToastHost />
  </StrictMode>,
);
