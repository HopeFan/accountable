import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderApp, user } from "../test-utils";
import { CopilotButton } from "./CopilotButton";
import { CopilotPanel } from "./CopilotPanel";
import { CopilotProvider } from "./CopilotProvider";
import { PROBLEMS, TRY_AGAIN } from "./queries";
import { answer, confirmation, done, held, lines, problem, step, stubCopilot } from "./test-copilot";

const NOTE =
  "Your questions and the records the Copilot reads are sent to OpenRouter and the company that runs the model.";

function show(options: Parameters<typeof stubCopilot>[0] = {}) {
  const calls = stubCopilot(options);
  const tree = (
    <CopilotProvider>
      <CopilotButton />
      <CopilotPanel />
      <button type="button">A page's own button</button>
    </CopilotProvider>
  );
  const view = renderApp(tree);
  return { calls, ...view };
}

const button = () => screen.getByRole("button", { name: "Copilot" });
const panel = () => screen.getByRole("region", { name: "Copilot" });
const box = () => screen.getByRole("textbox", { name: "Message the Copilot" }) as HTMLTextAreaElement;
const send = () => screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;

async function open() {
  await user().click(button());
  await screen.findByRole("region", { name: "Copilot" });
}

async function ask(text: string) {
  await user().type(box(), text);
  await user().click(send());
}

describe("opening and closing", () => {
  it("is closed to begin with, and reads nothing until it's opened", async () => {
    const { calls } = show();
    expect(screen.queryByRole("region", { name: "Copilot" })).toBeNull();
    expect(calls).toEqual([]);
    await open();
    await waitFor(() => expect(calls).toEqual([{ method: "GET", path: "/copilot/status", body: undefined }]));
  });

  it("opens from the button, puts focus in the message box, and is a region, not a dialog", async () => {
    show();
    await open();
    expect(document.activeElement).toBe(box());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(panel().tagName).toBe("SECTION");
  });

  it("closes from the button, from Close and from Escape inside it, each giving focus back to the button", async () => {
    show();
    await open();
    await user().click(button());
    expect(screen.queryByRole("region", { name: "Copilot" })).toBeNull();
    expect(document.activeElement).toBe(button());

    await open();
    await user().click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("region", { name: "Copilot" })).toBeNull();
    expect(document.activeElement).toBe(button());

    await open();
    await user().keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: "Copilot" })).toBeNull();
    expect(document.activeElement).toBe(button());
  });

  it("ignores Escape when focus is outside it, so the page keeps its own Escape", async () => {
    show();
    await open();
    screen.getByRole("button", { name: "A page's own button" }).focus();
    await user().keyboard("{Escape}");
    expect(panel()).toBeTruthy();
  });

  it("leaves the page usable beside it: it dims nothing and traps no focus", async () => {
    show();
    await open();
    const own = screen.getByRole("button", { name: "A page's own button" });
    await user().click(own);
    expect(document.activeElement).toBe(own);
    expect(document.querySelector("[data-aria-hidden]")).toBeNull();
  });

  it("shows the model's name, the header's New chat and Close, and the note under the box", async () => {
    show({ status: { available: true, model: "vendor/some-model:free" } });
    await open();
    expect(await screen.findByText("vendor/some-model:free")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Copilot" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "New chat" })).toBeTruthy();
    expect(screen.getByText(NOTE)).toBeTruthy();
  });

  it("reads the status again when the window is used again, so a key added meanwhile shows up", async () => {
    const { calls } = show();
    await open();
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => {
      window.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(calls.filter((call) => call.path === "/copilot/status")).toHaveLength(2));
  });
});

describe("the conversation", () => {
  it("is kept when the panel is closed and opened again", async () => {
    show({ replies: [lines(step("s1", "done"), answer("Four deals close."))] });
    await open();
    await ask("Which deals close?");
    expect(await screen.findByText("Four deals close.")).toBeTruthy();
    await user().click(button());
    await user().click(button());
    expect(screen.getByText("Which deals close?")).toBeTruthy();
    expect(screen.getByText("Four deals close.")).toBeTruthy();
    expect(screen.getByText("Looked up deals")).toBeTruthy();
  });

  it("keeps a confirmation waiting across closing and opening", async () => {
    show({ replies: [lines(confirmation("c-1", "Move Acme to Negotiation"))] });
    await open();
    await ask("Move Acme");
    expect(await screen.findByText("Move Acme to Negotiation")).toBeTruthy();
    await user().click(button());
    await user().click(button());
    expect(screen.getByRole("button", { name: "Confirm" })).toBeTruthy();
  });

  it("is gone after New chat, and a reply arriving later shows nothing", async () => {
    const reply = held();
    show({ replies: [reply] });
    await open();
    await ask("Hello there");
    await user().click(screen.getByRole("button", { name: "New chat" }));
    expect(screen.queryByText("Hello there")).toBeNull();
    reply.push(lines(answer("Too late.")));
    reply.end();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(screen.queryByText("Too late.")).toBeNull();
    expect(screen.getByText(/Ask about your organizations/)).toBeTruthy();
  });

  it("is gone at sign-out, which ends the session's tree, and nothing shows to whoever signs in next", async () => {
    const reply = held();
    const first = show({ replies: [reply] });
    await open();
    await ask("A private question");
    first.unmount();
    reply.push(lines(answer("A private answer.")));
    reply.end();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    show();
    await open();
    expect(screen.queryByText("A private question")).toBeNull();
    expect(screen.queryByText("A private answer.")).toBeNull();
  });

  it("shows the person's messages, the steps and the answers, oldest first", async () => {
    show({ replies: [lines(step("s1", "working"), step("s1", "done"), answer("One."))] });
    await open();
    await ask("First");
    await screen.findByText("One.");
    const text = panel().textContent ?? "";
    expect(text.indexOf("First")).toBeLessThan(text.indexOf("Looked up deals"));
    expect(text.indexOf("Looked up deals")).toBeLessThan(text.indexOf("One."));
  });

  it("is a polite live region, so steps and answers are announced", async () => {
    show();
    await open();
    expect(panel().querySelector("[aria-live='polite']")).toBeTruthy();
  });

  it("answers as plain text, never reading Markdown or HTML", async () => {
    show({ replies: [lines(answer("**Bold** <img src=x onerror=alert(1)> [link](https://evil.example)"))] });
    await open();
    await ask("Hi");
    await screen.findByText(/\*\*Bold\*\*/);
    expect(panel().querySelector("img, a, strong")).toBeNull();
  });
});

describe("the message box", () => {
  it("sends on Enter, clears the box, and starts a new line on Shift and Enter", async () => {
    const { calls } = show({ replies: [lines(answer("Ok."))] });
    await open();
    await user().type(box(), "First line{Shift>}{Enter}{/Shift}Second line");
    expect(box().value).toBe("First line\nSecond line");
    expect(calls.filter((call) => call.path === "/copilot/chat")).toHaveLength(0);
    await user().keyboard("{Enter}");
    await screen.findByText("Ok.");
    expect(box().value).toBe("");
    expect(calls.find((call) => call.path === "/copilot/chat")?.body).toEqual({
      messages: [{ role: "user", text: "First line\nSecond line" }],
    });
  });

  it("has Send off while the box is empty and while a message is being worked on", async () => {
    const reply = held();
    const { calls } = show({ replies: [reply] });
    await open();
    expect(send().disabled).toBe(true);
    await user().type(box(), "Hello");
    expect(send().disabled).toBe(false);
    await user().click(send());
    await user().type(box(), "More");
    expect(send().disabled).toBe(true);
    await user().keyboard("{Enter}");
    expect(box().value).toBe("More");
    expect(calls.filter((call) => call.path === "/copilot/chat")).toHaveLength(1);
    reply.push(lines(answer("Done.")));
    reply.end();
    await waitFor(() => expect(send().disabled).toBe(false));
  });

  it("drops Send's Sea Green while it is off, so it never looks ready", async () => {
    show();
    await open();
    expect(send().className).not.toContain("btn-primary");
    expect(send().className).toContain("btn-secondary");
    await user().type(box(), "Hello");
    expect(send().className).toContain("btn-primary");
  });

  it("takes at most 2,000 characters", async () => {
    show();
    await open();
    expect(box().maxLength).toBe(2000);
  });

  it("has three examples that fill the box without sending", async () => {
    const { calls } = show();
    await open();
    const examples = [
      "Which deals are closing this month?",
      "Which follow-ups are overdue?",
      "Which invoices are overdue?",
    ];
    for (const example of examples) expect(screen.getByRole("button", { name: example })).toBeTruthy();
    await user().click(screen.getByRole("button", { name: examples[1] }));
    expect(box().value).toBe(examples[1]);
    expect(document.activeElement).toBe(box());
    expect(calls.filter((call) => call.path === "/copilot/chat")).toEqual([]);
  });

  it("drops the empty state's examples once there is a conversation", async () => {
    show({ replies: [lines(answer("Ok."))] });
    await open();
    await ask("Hi");
    await screen.findByText("Ok.");
    expect(screen.queryByText(/Ask about your organizations/)).toBeNull();
  });

  it("has the note under the box in every state", async () => {
    const reply = held();
    show({ replies: [reply] });
    await open();
    expect(screen.getByText(NOTE)).toBeTruthy();
    await ask("Hi");
    expect(screen.getByText(NOTE)).toBeTruthy();
    reply.push(lines(answer("Ok.")));
    reply.end();
    await screen.findByText("Ok.");
    expect(screen.getByText(NOTE)).toBeTruthy();
  });
});

describe("a confirmation in the conversation", () => {
  it("is confirmed with its button and shrinks to one line, with what was done under it", async () => {
    const { calls } = show({
      replies: [
        lines(confirmation("c-1", "Move Acme to Negotiation")),
        lines(step("c1", "done", { kind: "change" }), done()),
      ],
    });
    await open();
    await ask("Move Acme");
    await user().click(await screen.findByRole("button", { name: "Confirm" }));
    expect(await screen.findByText("Done. Acme renewal is now in Negotiation.")).toBeTruthy();
    expect(screen.getByText("Confirmed: Move Acme to Negotiation")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    expect(calls.map((call) => call.path)).toContain("/copilot/confirmations/c-1/confirm");
  });

  it("is cancelled with its button, which changes nothing", async () => {
    const { calls } = show({ replies: [lines(confirmation("c-1", "Move Acme to Negotiation"))] });
    await open();
    await ask("Move Acme");
    await user().click(await screen.findByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Cancelled: Move Acme to Negotiation")).toBeTruthy();
    await waitFor(() => expect(calls.at(-1)?.path).toBe("/copilot/confirmations/c-1/cancel"));
  });

  it("is cancelled by a new message", async () => {
    show({ replies: [lines(confirmation("c-1", "Move Acme")), lines(answer("Ok."))] });
    await open();
    await ask("Move Acme");
    await screen.findByRole("button", { name: "Confirm" });
    await ask("Never mind");
    expect(await screen.findByText("Cancelled: Move Acme")).toBeTruthy();
  });

  it("says what was made, what was refused and what wasn't tried when Confirm failed part way", async () => {
    show({
      replies: [
        lines(confirmation("c-1", "Move A", "Move B")),
        lines(done("Some changes weren't made. Made: Move A. Refused: Move B. That deal isn't there.", false)),
      ],
    });
    await open();
    await ask("Move both");
    await user().click(await screen.findByRole("button", { name: "Confirm" }));
    const failure = await screen.findByText(/Some changes weren't made/);
    expect(failure.textContent).toContain("Refused: Move B");
    expect(failure.closest("[role=alert]")).toBeTruthy();
  });
});

describe("when it can't work", () => {
  it("turns the box off with the message as soon as it opens, when there is no key", async () => {
    show({ status: { available: false, model: "openrouter/free", problem: "no_key" } });
    await open();
    expect(await screen.findByText(PROBLEMS.no_key)).toBeTruthy();
    expect(box().disabled).toBe(true);
    expect(send().disabled).toBe(true);
    expect(screen.getByText(NOTE)).toBeTruthy();
  });

  it("says it couldn't load, with Try again that reads the status again, when the status fails", async () => {
    const { calls } = show({ status: 500 });
    await open();
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Couldn't load this.")).toBeTruthy();
    await user().click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(calls.filter((call) => call.path === "/copilot/status").length).toBeGreaterThan(1));
  });

  it.each(Object.entries(PROBLEMS).filter(([code]) => code !== "no_key"))(
    "shows the %s problem in Z18's words, with Try again only where it can help",
    async (code, words) => {
      show({ replies: [lines(problem(code, words))] });
      await open();
      await ask("Hello");
      expect(await screen.findByText(words)).toBeTruthy();
      const tryAgain = screen.queryByRole("button", { name: "Try again" });
      expect(Boolean(tryAgain)).toBe(TRY_AGAIN.has(code));
      expect(screen.getByText(words).closest("[role=alert]")).toBeTruthy();
    },
  );

  it("asks the same question again with Try again", async () => {
    const { calls } = show({ replies: [lines(problem("unreachable", PROBLEMS.unreachable)), lines(answer("Back."))] });
    await open();
    await ask("Hello");
    await user().click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Back.")).toBeTruthy();
    const chats = calls.filter((call) => call.path === "/copilot/chat");
    expect(chats[1].body).toEqual(chats[0].body);
    expect(screen.getAllByText("Hello")).toHaveLength(1);
  });

  it("uses only the app's color tokens, so it follows light and dark mode", async () => {
    show({ replies: [lines(step("s1", "failed", { summary: "No." }), problem("rate_day", PROBLEMS.rate_day))] });
    await open();
    await ask("x");
    await screen.findByText(PROBLEMS.rate_day);
    expect(panel().innerHTML).not.toMatch(/#[0-9a-f]{3,6}\b|rgb\(|hsl\(|style=/i);
  });
});
