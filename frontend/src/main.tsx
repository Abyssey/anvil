import "@astryxdesign/core/reset.css";
import "@astryxdesign/core/astryx.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/App";
import { ColorModeProvider } from "@/shared/colorMode";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <ColorModeProvider>
        <App />
      </ColorModeProvider>
    </StrictMode>,
  );
}
