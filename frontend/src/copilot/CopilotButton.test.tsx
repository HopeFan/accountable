import { screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { renderApp, user } from "../test-utils";
import { CopilotButton } from "./CopilotButton";
import { CopilotProvider } from "./CopilotProvider";
import { stubCopilot } from "./test-copilot";

function show() {
  stubCopilot();
  renderApp(
    <CopilotProvider>
      <CopilotButton />
    </CopilotProvider>,
  );
  return screen.getByRole("button", { name: "Copilot" });
}

describe("the Copilot button", () => {
  it("is a round 32px button labeled Copilot, in the page color with the sparkles icon", () => {
    const button = show();
    expect(button.className).toContain("size-8");
    expect(button.className).toContain("rounded-full");
    expect(button.className).toContain("bg-page");
    expect(button.querySelector("svg.lucide-sparkles")?.getAttribute("aria-hidden")).toBe("true");
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("is Sea Green with Midnight text while the panel is open, and opens and closes with each click", async () => {
    const button = show();
    await user().click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.className).toContain("bg-sea-green");
    expect(button.className).toContain("text-midnight");
    await user().click(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.className).toContain("bg-page");
  });

  it("can be reached with the keyboard, and the global focus ring covers it", async () => {
    const button = show();
    await user().tab();
    expect(document.activeElement).toBe(button);
    expect(button.tagName).toBe("BUTTON");
    expect(readFileSync(path.resolve(__dirname, "../styles.css"), "utf8")).toMatch(
      /:focus-visible \{\s*outline: 2px solid var\(--color-focus\)/,
    );
  });
});
