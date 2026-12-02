import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { ApiError, api, streamLines } from "../lib/api";
import {
  EMPTY,
  again,
  apply,
  ask,
  confirming,
  history,
  isFinished,
  mark,
  problem,
  type Conversation,
} from "./conversation";
import { parseEvent } from "./queries";

const CHAT = "/copilot/chat";
const LOST_CONFIRM =
  "The connection was lost while the changes were being made. Some may have been made, and what's on screen is up to date. Check it before confirming again.";

/** What to say about a request that failed before the backend could answer in events. */
function failureWords(error: unknown): string | undefined {
  return error instanceof ApiError && error.kind !== "signed-out" ? error.message : undefined;
}

/**
 * The conversation, and what runs it (Z2 to Z4, Z9 to Z11). A message and a Confirm are streams of events, read as
 * their lines arrive and applied to the conversation one at a time. Leaving, as at sign-out, ends the stream, and
 * nothing it was still going to say shows.
 */
export function useCopilot() {
  const client = useQueryClient();
  const [conversation, show] = useState<Conversation>(EMPTY);
  // What the next step builds on, which a stream that is still arriving must not read from an older render.
  const latest = useRef<Conversation>(EMPTY);
  const running = useRef<AbortController | null>(null);

  useEffect(() => () => running.current?.abort(), []);

  function update(next: Conversation) {
    latest.current = next;
    show(next);
  }

  /** Reads one stream to its end, so the conversation says what happened, whatever happened. */
  async function run(path: string, body: unknown, lost?: { text: string; then: () => void }) {
    const own = new AbortController();
    running.current = own;
    let finished = false;
    try {
      for await (const line of streamLines(path, body, own.signal)) {
        const event = parseEvent(line);
        if (!event || own.signal.aborted) continue;
        update(apply(latest.current, event));
        finished = finished || isFinished(event);
        if (event.type === "done") void client.invalidateQueries();
      }
    } catch (error) {
      if (own.signal.aborted) return;
      update(
        lost
          ? problem(latest.current, "partly", lost.text)
          : problem(latest.current, "unreachable", failureWords(error)),
      );
      finished = true;
      lost?.then();
    }
    if (!finished && !own.signal.aborted) {
      update(lost ? problem(latest.current, "partly", lost.text) : problem(latest.current, "unreachable"));
      lost?.then();
    }
  }

  function send(text: string): boolean {
    const question = text.trim();
    if (!question || latest.current.working) return false;
    update(ask(latest.current, question));
    void run(CHAT, { messages: history(latest.current) });
    return true;
  }

  function tryAgain() {
    if (latest.current.working) return;
    update(again(latest.current));
    void run(CHAT, { messages: history(latest.current) });
  }

  function confirm(id: string) {
    if (latest.current.working) return;
    update(confirming(latest.current, id));
    // A Confirm that was lost may have made some of its changes, so the panel says so, and what's on screen is read again.
    void run(
      `/copilot/confirmations/${id}/confirm`,
      {},
      {
        text: LOST_CONFIRM,
        then: () => {
          update(mark(latest.current, id, "waiting"));
          void client.invalidateQueries();
        },
      },
    );
  }

  function cancel(id: string) {
    update(mark(latest.current, id, "cancelled"));
    api(`/copilot/confirmations/${id}/cancel`, { method: "POST", body: {} }).catch(() => undefined);
  }

  function reset() {
    running.current?.abort();
    update(EMPTY);
  }

  return { conversation, send, tryAgain, confirm, cancel, reset };
}
