import { vi } from "vitest";

import type { AnswerEvent, ConfirmationEvent, DoneEvent, ProblemEvent, StepEvent } from "./queries";

/** The events and replies the Copilot's tests stand in for the stream with. */

export function step(id: string, state: StepEvent["state"], more: Partial<StepEvent> = {}): StepEvent {
  const words = state === "working" ? "Looking up deals" : "Looked up deals";
  return {
    type: "step",
    id,
    tool: "list_deals",
    kind: "read",
    label: words,
    detail: "stage proposal",
    state,
    summary: state === "done" ? "4 deals found" : "",
    ...more,
  };
}

export function answer(text = "Four deals close in December."): AnswerEvent {
  return { type: "answer", text };
}

export function confirmation(id = "c-1", ...changes: string[]): ConfirmationEvent {
  const texts = changes.length > 0 ? changes : ["Move Acme renewal from Proposal to Negotiation"];
  return { type: "confirmation", id, changes: texts.map((text) => ({ text })) };
}

export function done(text = "Done. Acme renewal is now in Negotiation.", ok = true): DoneEvent {
  return { type: "done", ok, text };
}

export function problem(code: string, text = "Something stopped it."): ProblemEvent {
  return { type: "problem", code, text };
}

/** Events as the lines of a stream, which is how the backend sends them. */
export function lines(...events: object[]): string {
  return events.map((event) => `${JSON.stringify(event)}\n`).join("");
}

export type Call = { method: string; path: string; body: unknown };

/** A reply the test finishes by hand, so it can look at the panel while a stream is still arriving. */
export function held() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(started) {
      controller = started;
    },
  });
  return {
    stream,
    push: (text: string) => controller.enqueue(encoder.encode(text)),
    end: () => controller.close(),
  };
}

type Reply = string | string[] | ReturnType<typeof held> | Error;

function streamOf(reply: string | string[]) {
  const encoder = new TextEncoder();
  const chunks = typeof reply === "string" ? [reply] : reply;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

type Options = {
  /** What GET /copilot/status says, or the status it fails with. */
  status?: object | number;
  /** One for each message or Confirm, in order: its lines, its chunks, a reply held by hand, or a failure. */
  replies?: Reply[];
};

/** Stands in for the Copilot's routes. Every other route is a 404. Returns the calls made. */
export function stubCopilot({ status = { available: true, model: "openrouter/free" }, replies = [] }: Options = {}) {
  const calls: Call[] = [];
  const queue = [...replies];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const path = url.replace(/^\/api/, "");
    calls.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const json = (body: unknown, code = 200) =>
      new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json" } });
    if (path === "/copilot/status") return typeof status === "number" ? json({ detail: "No." }, status) : json(status);
    if (path.endsWith("/cancel")) return json({ ok: true });
    if (path === "/copilot/chat" || path.endsWith("/confirm")) {
      const next = queue.shift();
      if (next instanceof Error) throw next;
      if (next === undefined) return json({ detail: "The test has no reply left." }, 500);
      return new Response(typeof next === "string" || Array.isArray(next) ? streamOf(next) : next.stream, {
        status: 200,
      });
    }
    return json({ detail: "No route in the test" }, 404);
  });
  return calls;
}
