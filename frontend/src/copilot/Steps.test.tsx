import { render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { Steps } from "./Steps";
import { step } from "./test-copilot";

function row(state: "working" | "done" | "failed", more = {}) {
  const view = render(
    <ul>
      <Steps step={step("s1", state, more)} />
    </ul>,
  );
  return within(view.container.querySelector("li")!);
}

describe("a step", () => {
  it("says what it is doing while it works, with a spinner in Sea Green that is read out as working", () => {
    const item = row("working");
    expect(item.getByText("Looking up deals")).toBeTruthy();
    expect(item.getByText(". Working.", { exact: false }).className).toContain("sr-only");
    const spinner = document.querySelector("svg.animate-spin");
    expect(spinner?.getAttribute("class")).toContain("text-sea-green-text");
    expect(spinner?.getAttribute("aria-hidden")).toBe("true");
  });

  it("says what it asked for and what it found once done, with a check mark and no spinner", () => {
    const item = row("done");
    expect(item.getByText("Looked up deals")).toBeTruthy();
    expect(item.getByText("stage proposal: 4 deals found")).toBeTruthy();
    expect(item.getByText(". Done.", { exact: false })).toBeTruthy();
    expect(document.querySelector("svg.lucide-check")).toBeTruthy();
    expect(document.querySelector("svg.animate-spin")).toBeNull();
  });

  it("says why it failed, with its own icon and words, not colour alone", () => {
    const item = row("failed", { summary: "id 9: That deal isn't there." });
    expect(item.getByText("stage proposal: id 9: That deal isn't there.")).toBeTruthy();
    expect(item.getByText(". Failed.", { exact: false })).toBeTruthy();
    const alert = document.querySelector("svg.lucide-circle-alert");
    expect(alert?.getAttribute("class")).toContain("text-raspberry-text");
  });

  it("has a search icon for a look-up and a pencil for a change", () => {
    row("done");
    expect(document.querySelector("svg.lucide-search")).toBeTruthy();
    document.body.innerHTML = "";
    row("done", { kind: "change", tool: "move_deal" });
    expect(document.querySelector("svg.lucide-pencil")).toBeTruthy();
    expect(document.querySelector("svg.lucide-search")).toBeNull();
  });

  it("is at least 36px tall and shows nothing beneath when there is nothing to say", () => {
    const item = row("working", { detail: "", summary: "" });
    expect(item.getByText("Looking up deals").closest("li")?.className).toContain("min-h-9");
    expect(screen.queryByText(":")).toBeNull();
  });

  it("stops its spinner under reduced motion, because every animation does", async () => {
    const css = readFileSync(path.resolve(__dirname, "../styles.css"), "utf8");
    expect(css).toMatch(/prefers-reduced-motion: reduce\)[\s\S]*animation: none !important/);
  });
});
