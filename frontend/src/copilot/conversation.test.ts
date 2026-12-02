import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { EMPTY, MAX_HISTORY, apply, again, ask, confirming, history, isFinished, mark, problem } from "./conversation";
import { PROBLEMS, TRY_AGAIN, parseEvent } from "./queries";
import { answer, confirmation, done, problem as problemEvent, step } from "./test-copilot";

const SHARED = JSON.parse(readFileSync(path.resolve(__dirname, "../../../shared/copilot-problems.json"), "utf8")) as {
  messages: Record<string, string>;
  tryAgain: string[];
};

const kinds = (items: { kind: string }[]) => items.map((item) => item.kind);

describe("the conversation", () => {
  it("starts empty and idle", () => {
    expect(EMPTY).toEqual({ items: [], working: false, next: 1 });
  });

  it("adds the person's message and starts work", () => {
    const state = ask(EMPTY, "Which deals close this month?");
    expect(state.working).toBe(true);
    expect(state.items).toEqual([{ kind: "user", key: 1, text: "Which deals close this month?" }]);
  });

  it("adds a step, then changes the step with the same id to done, and to failed", () => {
    let state = apply(ask(EMPTY, "x"), step("s1", "working"));
    expect(state.items.at(-1)).toMatchObject({ kind: "step", step: { id: "s1", state: "working" } });
    state = apply(state, step("s1", "done"));
    expect(kinds(state.items)).toEqual(["user", "step"]);
    expect(state.items[1]).toMatchObject({ step: { state: "done", summary: "4 deals found" } });
    state = apply(state, step("s2", "working"));
    state = apply(state, step("s2", "failed", { summary: "Deal 9: not found" }));
    expect(state.items.at(-1)).toMatchObject({ step: { id: "s2", state: "failed", summary: "Deal 9: not found" } });
    expect(kinds(state.items)).toEqual(["user", "step", "step"]);
    expect(state.working).toBe(true);
  });

  it("keeps a step's place and key when it changes", () => {
    const first = apply(ask(EMPTY, "x"), step("s1", "working"));
    const second = apply(first, step("s1", "done"));
    expect(second.items[1].key).toBe(first.items[1].key);
  });

  it("ends the work with an answer, a confirmation, a done or a problem, and no step does", () => {
    const working = apply(ask(EMPTY, "x"), step("s1", "working"));
    expect(working.working).toBe(true);
    for (const event of [answer(), confirmation(), done(), problemEvent("busy")]) {
      expect(apply(working, event).working).toBe(false);
      expect(isFinished(event)).toBe(true);
    }
    expect(isFinished(step("s1", "done"))).toBe(false);
  });

  it("shows a confirmation as waiting, listing its changes", () => {
    const state = apply(ask(EMPTY, "x"), confirmation("c-9", "Move A", "Move B"));
    expect(state.items.at(-1)).toEqual({
      kind: "confirmation",
      key: 2,
      id: "c-9",
      changes: ["Move A", "Move B"],
      outcome: "waiting",
    });
  });

  it("cancels a waiting confirmation when a new message is sent", () => {
    const waiting = apply(ask(EMPTY, "x"), confirmation());
    const state = ask(waiting, "Never mind");
    expect(state.items.find((item) => item.kind === "confirmation")).toMatchObject({ outcome: "cancelled" });
  });

  it("answers a confirmation: confirming, then done shrinks it to confirmed", () => {
    const waiting = apply(ask(EMPTY, "x"), confirmation("c-1"));
    const going = confirming(waiting, "c-1");
    expect(going.working).toBe(true);
    expect(going.items.find((item) => item.kind === "confirmation")).toMatchObject({ outcome: "confirming" });
    const finished = apply(going, done());
    expect(finished.working).toBe(false);
    expect(finished.items.find((item) => item.kind === "confirmation")).toMatchObject({ outcome: "confirmed" });
    expect(finished.items.at(-1)).toMatchObject({ kind: "done", ok: true });
  });

  it("marks a confirmation cancelled, and expired when Confirm says so", () => {
    const waiting = apply(ask(EMPTY, "x"), confirmation("c-1"));
    expect(mark(waiting, "c-1", "cancelled").items.at(-1)).toMatchObject({ outcome: "cancelled" });
    const expired = apply(confirming(waiting, "c-1"), problemEvent("expired", PROBLEMS.expired));
    expect(expired.items.find((item) => item.kind === "confirmation")).toMatchObject({ outcome: "expired" });
    expect(expired.items.at(-1)).toMatchObject({ kind: "problem", code: "expired" });
  });

  it("keeps a done that stopped part way as one that wasn't ok", () => {
    const state = apply(
      confirming(apply(ask(EMPTY, "x"), confirmation("c-1")), "c-1"),
      done("Some changes weren't made.", false),
    );
    expect(state.items.at(-1)).toMatchObject({ kind: "done", ok: false });
  });

  it("turns a problem into a line that says whether trying again can help", () => {
    expect(
      apply(ask(EMPTY, "x"), problemEvent("unreachable", "Couldn't reach the model. Try again.")).items.at(-1),
    ).toMatchObject({
      kind: "problem",
      tryAgain: true,
    });
    expect(problem(ask(EMPTY, "x"), "rate_day").items.at(-1)).toMatchObject({
      tryAgain: false,
      text: PROBLEMS.rate_day,
    });
  });

  it("asks again by dropping what came after the last message", () => {
    let state = apply(apply(ask(EMPTY, "First"), answer("One.")), step("s1", "done"));
    state = apply(ask(state, "Second"), step("s2", "working"));
    state = apply(state, problemEvent("unreachable"));
    const retried = again(state);
    expect(retried.items.map((item) => item.kind)).toEqual(["user", "answer", "step", "user"]);
    expect(retried.working).toBe(true);
  });

  it("gives the last 20 messages as text for the next request, with no steps in them", () => {
    let state = EMPTY;
    for (let number = 0; number < 15; number += 1) {
      state = apply(apply(ask(state, `Q${number}`), step(`s${number}`, "done")), answer(`A${number}`));
    }
    const sent = history(ask(state, "Last"));
    expect(sent).toHaveLength(MAX_HISTORY);
    expect(sent.at(-1)).toEqual({ role: "user", text: "Last" });
    expect(sent.at(-2)).toEqual({ role: "assistant", text: "A14" });
    expect(sent.every((message) => ["user", "assistant"].includes(message.role))).toBe(true);
    expect(JSON.stringify(sent)).not.toContain("deals found");
  });

  it("tells the model about a confirmation waiting and what was done, and cuts long text", () => {
    let state = apply(ask(EMPTY, "Move it"), confirmation("c-1", "Move A to B"));
    state = apply(ask(state, "x".repeat(2500)), answer("y".repeat(5000)));
    const sent = history(state);
    expect(sent[1]).toEqual({
      role: "assistant",
      text: "You cancelled these changes, so nothing was changed: Move A to B.",
    });
    expect(history(apply(ask(EMPTY, "Move it"), confirmation("c-1", "Move A to B")))[1].text).toBe(
      "Waiting for you to confirm: Move A to B.",
    );
    expect(sent[2].text).toHaveLength(2000);
    expect(sent[3].text).toHaveLength(4000);
  });

  it("tells the model a confirmation was cancelled or expired, not that it is still waiting", () => {
    const cancelled = history(
      mark(apply(ask(EMPTY, "Move it"), confirmation("c-1", "Move A to B")), "c-1", "cancelled"),
    );
    expect(cancelled[1].text).toBe("You cancelled these changes, so nothing was changed: Move A to B.");
    const expired = history(mark(apply(ask(EMPTY, "Move it"), confirmation("c-1", "Move A to B")), "c-1", "expired"));
    expect(expired[1].text).toContain("expired");
    expect(expired[1].text).not.toContain("Waiting");
  });

  it("leaves a confirmed card to the done line that follows it", () => {
    const state = mark(apply(ask(EMPTY, "Move it"), confirmation("c-1", "Move A to B")), "c-1", "confirmed");
    expect(history(state)).toEqual([{ role: "user", text: "Move it" }]);
  });
});

describe("a stream's lines", () => {
  it("reads an event, and nothing from a line that isn't one", () => {
    expect(parseEvent(JSON.stringify(answer("Hi")))).toEqual(answer("Hi"));
    for (const line of ["{", "[]", "null", '{"type":"other"}', '"answer"', "12"]) expect(parseEvent(line)).toBeNull();
  });
});

describe("Z18's problems", () => {
  it("has the same words and the same ones to try again as the backend", () => {
    expect(PROBLEMS).toEqual(SHARED.messages);
    expect([...TRY_AGAIN].sort()).toEqual([...SHARED.tryAgain].sort());
  });
});
