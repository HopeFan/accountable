import { createContext, useContext, useRef, useState, type ReactNode, type RefObject } from "react";

import { useCopilot } from "./useCopilot";

type CopilotState = ReturnType<typeof useCopilot> & {
  open: boolean;
  /** Opens the panel, or closes it and puts focus back on the button (Z1). */
  toggle: () => void;
  close: () => void;
  button: RefObject<HTMLButtonElement | null>;
};

const Copilot = createContext<CopilotState | null>(null);

/**
 * Whether the panel is open, and the conversation, for the top bar's button and the panel. It sits in the
 * signed-in tree, so each session has its own, and the panel only hides, so closing keeps the conversation (Z2).
 */
export function CopilotProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const copilot = useCopilot();

  function close() {
    setOpen(false);
    button.current?.focus();
  }

  const toggle = () => (open ? close() : setOpen(true));

  return <Copilot value={{ ...copilot, open, toggle, close, button }}>{children}</Copilot>;
}

export function useCopilotPanel(): CopilotState {
  const state = useContext(Copilot);
  if (!state) throw new Error("The Copilot's button and panel go inside its provider.");
  return state;
}
