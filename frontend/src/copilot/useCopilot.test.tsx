import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { CONNECTION_MESSAGE } from "../lib/api";
import { queryDefaults } from "../lib/queryDefaults";
import { PROBLEMS } from "./queries";
import { answer, confirmation, done, held, lines, problem, step, stubCopilot } from "./test-copilot";
import { useCopilot } from "./useCopilot";

function setup() {
  const client = new QueryClient({ defaultOptions: queryDefaults });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, ...renderHook(() => useCopilot(), { wrapper }) };
}

const kinds = (result: { current: ReturnType<typeof useCopilot> }) =>
  result.current.conversation.items.map((item) => item.kind);

describe("sending a message", () => {
  it("sends it with the history and shows the steps and the answer", async () => {
    const calls = stubCopilot({
      replies: [lines(step("s1", "working"), step("s1", "done"), answer("One.")), lines(answer("Two."))],
    });
    const { result } = setup();
    await act(async () => void result.current.send("First?"));
    await waitFor(() => expect(result.current.conversation.working).toBe(false));
    expect(kinds(result)).toEqual(["user", "step", "answer"]);
    expect(calls[0]).toEqual({
      method: "POST",
      path: "/copilot/chat",
      body: { messages: [{ role: "user", text: "First?" }] },
    });

    await act(async () => void result.current.send("And then?"));
    await waitFor(() => expect(result.current.conversation.working).toBe(false));
    expect(calls[1].body).toEqual({
      messages: [
        { role: "user", text: "First?" },
        { role: "assistant", text: "One." },
        { role: "user", text: "And then?" },
      ],
    });
  });

  it("applies each event as its chunk arrives, even one split across two chunks", async () => {
    const reply = held();
    stubCopilot({ replies: [reply] });
    const { result } = setup();
    await act(async () => void result.current.send("Go"));
    const first = JSON.stringify(step("s1", "working"));
    reply.push(`${first}\n`);
    await waitFor(() => expect(kinds(result)).toEqual(["user", "step"]));
    expect(result.current.conversation.working).toBe(true);

    const second = JSON.stringify(step("s1", "done"));
    reply.push(second.slice(0, 20));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(result.current.conversation.items[1]).toMatchObject({ step: { state: "working" } });
    reply.push(`${second.slice(20)}\n${JSON.stringify(answer("Done."))}\n`);
    await waitFor(() => expect(kinds(result)).toEqual(["user", "step", "answer"]));
    expect(result.current.conversation.items[1]).toMatchObject({ step: { state: "done" } });
    reply.end();
    await waitFor(() => expect(result.current.conversation.working).toBe(false));
  });

  it("refuses a second message while one runs", async () => {
    const reply = held();
    const calls = stubCopilot({ replies: [reply, lines(answer("Never asked."))] });
    const { result } = setup();
    let accepted = true;
    await act(async () => void result.current.send("One"));
    await act(async () => {
      accepted = result.current.send("Two");
    });
    expect(accepted).toBe(false);
    expect(calls.filter((call) => call.path === "/copilot/chat")).toHaveLength(1);
    reply.push(lines(answer("Ok.")));
    reply.end();
    await waitFor(() => expect(result.current.conversation.working).toBe(false));
  });

  it("ignores a blank message", async () => {
    const calls = stubCopilot();
    const { result } = setup();
    await act(async () => void result.current.send("   "));
    expect(calls).toEqual([]);
    expect(kinds(result)).toEqual([]);
  });

  it("shows a problem event and offers to try again, which asks the same question once more", async () => {
    const calls = stubCopilot({
      replies: [lines(step("s1", "done"), problem("unreachable", PROBLEMS.unreachable)), lines(answer("Back."))],
    });
    const { result } = setup();
    await act(async () => void result.current.send("Hello"));
    await waitFor(() => expect(kinds(result)).toEqual(["user", "step", "problem"]));
    await act(async () => result.current.tryAgain());
    await waitFor(() => expect(kinds(result)).toEqual(["user", "answer"]));
    expect(calls[1].body).toEqual(calls[0].body);
  });

  it("shows a stream that ends with no final event as a problem", async () => {
    stubCopilot({ replies: [lines(step("s1", "working"))] });
    const { result } = setup();
    await act(async () => void result.current.send("Hello"));
    await waitFor(() => expect(result.current.conversation.working).toBe(false));
    expect(result.current.conversation.items.at(-1)).toMatchObject({
      kind: "problem",
      code: "unreachable",
      text: PROBLEMS.unreachable,
    });
  });

  it("says the connection was lost when the request can't be made", async () => {
    stubCopilot({ replies: [new TypeError("Failed to fetch")] });
    const { result } = setup();
    await act(async () => void result.current.send("Hello"));
    await waitFor(() => expect(result.current.conversation.working).toBe(false));
    expect(result.current.conversation.items.at(-1)).toMatchObject({ kind: "problem", text: CONNECTION_MESSAGE });
  });
});

describe("the end of a session", () => {
  it("ends the stream when the hook goes, and a reply arriving later shows nothing, and nothing reaches the console", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const reply = held();
    stubCopilot({ replies: [reply] });
    const { result, unmount } = setup();
    await act(async () => void result.current.send("Hello"));
    const before = result.current.conversation;
    unmount();
    reply.push(lines(answer("Too late.")));
    reply.end();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(result.current.conversation).toBe(before);
    expect(errors).not.toHaveBeenCalled();
  });

  it("ends the conversation on New chat, and what arrives after shows nothing", async () => {
    const reply = held();
    stubCopilot({ replies: [reply] });
    const { result } = setup();
    await act(async () => void result.current.send("Hello"));
    act(() => result.current.reset());
    expect(kinds(result)).toEqual([]);
    expect(result.current.conversation.working).toBe(false);
    reply.push(lines(answer("Too late.")));
    reply.end();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(kinds(result)).toEqual([]);
  });
});

describe("confirming", () => {
  async function waiting(extra: Parameters<typeof stubCopilot>[0] = {}) {
    const calls = stubCopilot({ ...extra, replies: [lines(confirmation("c-1", "Move A")), ...(extra.replies ?? [])] });
    const hook = setup();
    await act(async () => void hook.result.current.send("Move A"));
    await waitFor(() => expect(kinds(hook.result)).toEqual(["user", "confirmation"]));
    return { ...hook, calls };
  }

  it("makes the Confirm request without calls in it, shows what was done and reads everything again", async () => {
    const { result, client, calls } = await waiting({ replies: [lines(step("c1", "done"), done())] });
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await act(async () => result.current.confirm("c-1"));
    await waitFor(() => expect(result.current.conversation.working).toBe(false));
    expect(calls.at(-1)).toEqual({ method: "POST", path: "/copilot/confirmations/c-1/confirm", body: {} });
    expect(result.current.conversation.items.at(-1)).toMatchObject({ kind: "done", ok: true });
    expect(result.current.conversation.items[1]).toMatchObject({ kind: "confirmation", outcome: "confirmed" });
    expect(invalidate).toHaveBeenCalled();
  });

  it("reads everything again after a confirmation that failed part way, and says what was made", async () => {
    const { result, client } = await waiting({ replies: [lines(done("Some changes weren't made. Made: A.", false))] });
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await act(async () => result.current.confirm("c-1"));
    await waitFor(() => expect(result.current.conversation.working).toBe(false));
    expect(result.current.conversation.items.at(-1)).toMatchObject({ kind: "done", ok: false });
    expect(invalidate).toHaveBeenCalled();
  });

  it("puts the card back when the confirm request is lost, and reads everything again", async () => {
    const { result, client } = await waiting({ replies: [new TypeError("Failed to fetch")] });
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await act(async () => result.current.confirm("c-1"));
    await waitFor(() => expect(result.current.conversation.working).toBe(false));
    expect(result.current.conversation.items[1]).toMatchObject({ kind: "confirmation", outcome: "waiting" });
    expect(invalidate).toHaveBeenCalled();
  });

  it("says some changes may have been made when the confirm request is lost, with no Try again", async () => {
    const { result } = await waiting({ replies: [new TypeError("Failed to fetch")] });
    await act(async () => result.current.confirm("c-1"));
    await waitFor(() => expect(result.current.conversation.working).toBe(false));
    const last = result.current.conversation.items.at(-1);
    expect(last).toMatchObject({ kind: "problem", tryAgain: false });
    expect(last).toMatchObject({ text: expect.stringContaining("Some may have been made") });
  });

  it("shows an expired confirmation as that, and nothing is read again", async () => {
    const { result, client } = await waiting({ replies: [lines(problem("expired", PROBLEMS.expired))] });
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await act(async () => result.current.confirm("c-1"));
    await waitFor(() => expect(result.current.conversation.working).toBe(false));
    expect(result.current.conversation.items[1]).toMatchObject({ outcome: "expired" });
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("cancels with a request and a card that shrinks, without reading anything again", async () => {
    const { result, client, calls } = await waiting();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await act(async () => result.current.cancel("c-1"));
    expect(result.current.conversation.items[1]).toMatchObject({ outcome: "cancelled" });
    await waitFor(() =>
      expect(calls.at(-1)).toEqual({ method: "POST", path: "/copilot/confirmations/c-1/cancel", body: {} }),
    );
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("reads nothing again after a plain answer", async () => {
    stubCopilot({ replies: [lines(answer("Hi."))] });
    const { result, client } = setup();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await act(async () => void result.current.send("Hello"));
    await waitFor(() => expect(result.current.conversation.working).toBe(false));
    expect(invalidate).not.toHaveBeenCalled();
  });
});
