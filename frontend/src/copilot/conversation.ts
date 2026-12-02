/** The Copilot's conversation as a plain value, with no React in it (Z2). Each event changes it the one way. */

import { PROBLEMS, TRY_AGAIN, type CopilotEvent, type StepEvent } from "./queries";

export const MAX_HISTORY = 20;
export const MAX_QUESTION = 2000;
const MAX_EARLIER = 4000;

export type Outcome = "waiting" | "confirming" | "confirmed" | "cancelled" | "expired";

export type Item =
  | { kind: "user"; key: number; text: string }
  | { kind: "step"; key: number; step: StepEvent }
  | { kind: "answer"; key: number; text: string }
  | { kind: "confirmation"; key: number; id: string; changes: string[]; outcome: Outcome }
  | { kind: "done"; key: number; ok: boolean; text: string }
  | { kind: "problem"; key: number; code: string; text: string; tryAgain: boolean };

export type Conversation = { items: Item[]; working: boolean; next: number };

export const EMPTY: Conversation = { items: [], working: false, next: 1 };

function add(state: Conversation, make: (key: number) => Item, working = state.working): Conversation {
  return { items: [...state.items, make(state.next)], working, next: state.next + 1 };
}

/** The person's message, which starts the work. A confirmation still waiting is cancelled by it (Z10). */
export function ask(state: Conversation, text: string): Conversation {
  const items = state.items.map((item) =>
    item.kind === "confirmation" && item.outcome === "waiting" ? { ...item, outcome: "cancelled" as const } : item,
  );
  return add({ ...state, items }, (key) => ({ kind: "user", key, text }), true);
}

/** The same question once more: whatever came after the last message is dropped. */
export function again(state: Conversation): Conversation {
  const last = state.items.findLastIndex((item) => item.kind === "user");
  return last < 0 ? state : { ...state, items: state.items.slice(0, last + 1), working: true };
}

/** Starts a confirmation's Confirm, which is work too. */
export function confirming(state: Conversation, id: string): Conversation {
  return { ...mark(state, id, "confirming"), working: true };
}

export function mark(state: Conversation, id: string, outcome: Outcome): Conversation {
  const items = state.items.map((item) =>
    item.kind === "confirmation" && item.id === id ? { ...item, outcome } : item,
  );
  return { ...state, items };
}

function withStep(state: Conversation, step: StepEvent): Conversation {
  const place = state.items.findIndex((item) => item.kind === "step" && item.step.id === step.id);
  if (place < 0) return add(state, (key) => ({ kind: "step", key, step }));
  const items = state.items.map((item, at) => (at === place ? { ...item, step } : item));
  return { ...state, items };
}

/** The confirmation that is being confirmed, if any. */
function confirmingId(state: Conversation): string | undefined {
  const found = state.items.find((item) => item.kind === "confirmation" && item.outcome === "confirming");
  return found?.kind === "confirmation" ? found.id : undefined;
}

export function apply(state: Conversation, event: CopilotEvent): Conversation {
  switch (event.type) {
    case "step":
      return withStep(state, event);
    case "confirmation":
      return add(
        state,
        (key) => ({
          kind: "confirmation",
          key,
          id: event.id,
          changes: event.changes.map((c) => c.text),
          outcome: "waiting",
        }),
        false,
      );
    case "answer":
      return add(state, (key) => ({ kind: "answer", key, text: event.text }), false);
    case "done":
      return finishConfirming(
        add(state, (key) => ({ kind: "done", key, ok: event.ok, text: event.text }), false),
        "confirmed",
      );
    case "problem":
      return problem(state, event.code, event.text);
  }
}

/** A problem under the message that failed. After a Confirm, the card it came from says so too. */
export function problem(
  state: Conversation,
  code: string,
  text = PROBLEMS[code] ?? PROBLEMS.unreachable,
): Conversation {
  const added = add(state, (key) => ({ kind: "problem", key, code, text, tryAgain: TRY_AGAIN.has(code) }), false);
  return code === "expired" ? finishConfirming(added, "expired") : added;
}

function finishConfirming(state: Conversation, outcome: Outcome): Conversation {
  const id = confirmingId(state);
  return id === undefined ? state : mark(state, id, outcome);
}

/** Whether the stream has said its last word, so the one that ends with none is a problem. */
export function isFinished(event: CopilotEvent): boolean {
  return event.type !== "step";
}

/** The last 20 messages as text, for the next request: the person's, and the Copilot's answers and what was done. */
export type Message = { role: "user" | "assistant"; text: string };

export function history(state: Conversation): Message[] {
  const messages = state.items.flatMap((item): Message[] => {
    if (item.kind === "user") return [{ role: "user" as const, text: item.text }];
    if (item.kind === "answer" || item.kind === "done") return [{ role: "assistant" as const, text: item.text }];
    if (item.kind === "confirmation") {
      const changes = item.changes.join("; ");
      const said: Record<Outcome, string | undefined> = {
        waiting: `Waiting for you to confirm: ${changes}.`,
        confirming: `Waiting for you to confirm: ${changes}.`,
        cancelled: `You cancelled these changes, so nothing was changed: ${changes}.`,
        expired: `These changes expired before they were confirmed, so nothing was changed: ${changes}.`,
        // What was made, or what stopped it, is the "done" item that follows.
        confirmed: undefined,
      };
      const text = said[item.outcome];
      return text ? [{ role: "assistant" as const, text }] : [];
    }
    return [];
  });
  return messages.slice(-MAX_HISTORY).map(({ role, text }): Message => ({
    role,
    text: role === "user" ? text.slice(0, MAX_QUESTION) : text.slice(0, MAX_EARLIER),
  }));
}
