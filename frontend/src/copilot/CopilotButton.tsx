import { Sparkles } from "lucide-react";

import { useCopilotPanel } from "./CopilotProvider";

/** The top bar's round button, which opens and closes the panel (Z1). Sea Green while the panel is open. */
export function CopilotButton() {
  const { open, toggle, button } = useCopilotPanel();
  return (
    <button
      ref={button}
      type="button"
      aria-label="Copilot"
      aria-expanded={open}
      onClick={toggle}
      className={`inline-flex size-8 flex-none items-center justify-center rounded-full ${
        open ? "bg-sea-green text-midnight" : "bg-page text-ink hover:bg-raised"
      }`}
    >
      <Sparkles size={17} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}
