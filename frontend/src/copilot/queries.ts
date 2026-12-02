import { useQuery } from "@tanstack/react-query";

import { api } from "../lib/api";

export type CopilotStatus = { available: boolean; model: string; problem?: string };

/**
 * Whether the Copilot can work and which model it uses. Read while the panel is open, and again when the
 * window is used again, so a key added while the page is open shows up (Z18). Never the key.
 */
export function useCopilotStatus(open: boolean) {
  return useQuery({
    queryKey: ["copilot", "status"],
    queryFn: () => api<CopilotStatus>("/copilot/status"),
    enabled: open,
  });
}

export type StepEvent = {
  type: "step";
  id: string;
  tool: string;
  kind: "read" | "change";
  label: string;
  detail: string;
  state: "working" | "done" | "failed";
  summary: string;
};
export type ConfirmationEvent = { type: "confirmation"; id: string; changes: { text: string }[] };
export type AnswerEvent = { type: "answer"; text: string };
export type DoneEvent = { type: "done"; ok: boolean; text: string };
export type ProblemEvent = { type: "problem"; code: string; text: string };
export type CopilotEvent = StepEvent | ConfirmationEvent | AnswerEvent | DoneEvent | ProblemEvent;

const EVENT_TYPES = ["step", "confirmation", "answer", "done", "problem"];

/** One line of a stream as an event, or null for a line that isn't one. */
export function parseEvent(line: string): CopilotEvent | null {
  try {
    const event: unknown = JSON.parse(line);
    if (typeof event === "object" && event !== null && EVENT_TYPES.includes((event as { type?: string }).type ?? "")) {
      return event as CopilotEvent;
    }
  } catch {
    // A line that isn't JSON is no event.
  }
  return null;
}

/** Z18's problems by code, mirrored from the backend and checked against shared/copilot-problems.json. */
export const PROBLEMS: Record<string, string> = {
  no_key: "The Copilot isn't set up yet. Ask whoever runs Accountable to add an OpenRouter key.",
  key_refused: "OpenRouter didn't accept the key. Check the key the Copilot is set up with.",
  rate_minute: "OpenRouter's limit on requests a minute has been reached. Wait a minute and try again.",
  rate_day:
    "The free daily limit on OpenRouter has been used up. Try again tomorrow, or add credits to the OpenRouter account.",
  rate_unknown:
    "OpenRouter's request limit has been reached. Wait a minute and try again. A free key also has a daily limit.",
  no_credit: "The OpenRouter account has no credit for this model.",
  no_tools: "This model can't use the Copilot's tools. Try again, or ask for another model to be set.",
  unreachable: "Couldn't reach the model. Try again.",
  too_many_rounds: "That took too many steps. Try a narrower question.",
  busy: "The Copilot is still working on your last message.",
  expired: "That change has expired. Ask again.",
};

/** The problems where trying again can help (Z18). */
export const TRY_AGAIN = new Set(["rate_minute", "rate_unknown", "no_tools", "unreachable", "too_many_rounds"]);
