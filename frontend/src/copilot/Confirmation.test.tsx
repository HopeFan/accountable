import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { user } from "../test-utils";
import { Confirmation } from "./Confirmation";
import type { Outcome } from "./conversation";

function card(changes: string[], outcome: Outcome = "waiting", more = {}) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(<Confirmation changes={changes} outcome={outcome} onConfirm={onConfirm} onCancel={onCancel} {...more} />);
  return { onConfirm, onCancel };
}

describe("a confirmation", () => {
  it("is titled for one change", () => {
    card(["Move Acme renewal from Proposal to Negotiation"]);
    expect(screen.getByText("Confirm this change")).toBeTruthy();
    expect(screen.getByText("Move Acme renewal from Proposal to Negotiation")).toBeTruthy();
  });

  it("is titled for several, with a line for each", () => {
    card(["Move A", "Move B", "Move C", "Move D"]);
    expect(screen.getByText("Confirm these 4 changes")).toBeTruthy();
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Move A",
      "Move B",
      "Move C",
      "Move D",
    ]);
  });

  it("scrolls inside the card when there are more than six", () => {
    card(Array.from({ length: 7 }, (_, number) => `Change ${number}`));
    expect(screen.getByRole("list").className).toContain("max-h-60");
    expect(screen.getByRole("list").className).toContain("overflow-y-auto");
  });

  it("does not scroll for six or fewer", () => {
    card(Array.from({ length: 6 }, (_, number) => `Change ${number}`));
    expect(screen.getByRole("list").className).not.toContain("overflow-y-auto");
  });

  it("makes each request with its own button", async () => {
    const { onConfirm, onCancel } = card(["Move A"]);
    await user().click(screen.getByRole("button", { name: "Confirm" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
    await user().click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("styles Confirm as a form's save button, Sea Green with Midnight text, and Cancel plain", () => {
    card(["Move A"]);
    expect(screen.getByRole("button", { name: "Confirm" }).className).toContain("btn-primary");
    expect(screen.getByRole("button", { name: "Cancel" }).className).toContain("btn-secondary");
  });

  it("turns both buttons off while it is being confirmed, or while another message is being worked on", () => {
    card(["Move A"], "confirming");
    expect((screen.getByRole("button", { name: "Confirm" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("turns the buttons off when asked to", () => {
    card(["Move A"], "waiting", { disabled: true });
    expect((screen.getByRole("button", { name: "Confirm" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it.each([
    ["confirmed", "Confirmed: Move A"],
    ["cancelled", "Cancelled: Move A"],
    ["expired", "Expired: Move A"],
  ] as const)("shrinks to one line, without buttons, once %s", (outcome, line) => {
    card(["Move A"], outcome);
    expect(screen.getByText(line)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("counts its changes in the line it shrinks to", () => {
    card(["Move A", "Move B"], "confirmed");
    expect(screen.getByText("Confirmed: 2 changes")).toBeTruthy();
  });
});
