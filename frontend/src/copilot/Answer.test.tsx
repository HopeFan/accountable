import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Answer } from "./Answer";

describe("an answer", () => {
  it("keeps its line breaks", () => {
    render(<Answer text={"Four deals close.\nHarbor renewal\nAcme upgrade"} />);
    const text = screen.getByText(/Four deals close/);
    expect(text.textContent).toBe("Four deals close.\nHarbor renewal\nAcme upgrade");
    expect(text.className).toContain("whitespace-pre-wrap");
  });

  it("shows Markdown, an image and HTML as text, loads nothing and makes no link", () => {
    const text =
      '**Bold** [a link](https://evil.example) ![pixel](https://evil.example/p.png) <img src="https://evil.example/x.png" onerror="alert(1)"> <a href="https://evil.example">here</a> <script>alert(1)</script>';
    const { container } = render(<Answer text={text} />);
    expect(container.textContent).toBe(text);
    expect(container.querySelectorAll("img, a, script, strong, [onerror]")).toHaveLength(0);
    expect(container.children).toHaveLength(1);
    expect(container.firstElementChild?.children).toHaveLength(0);
  });

  it("shows a record's name as text, not a link", () => {
    const { container } = render(<Answer text="Harbor & Pine renewal is in Proposal." />);
    expect(container.querySelector("a")).toBeNull();
  });
});
