import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";
import { setCurrency } from "../lib/currency";

// Tests state dates such as "Oct 30, 3:20 PM" for a fixed moment. Without a fixed
// zone, a machine ahead of UTC shows the next day and those tests fail there.
process.env.TZ = "UTC";

afterEach(() => cleanup());

// The currency is module state and local storage; start every test in USD.
beforeEach(() => {
  localStorage.clear();
  setCurrency("USD");
  localStorage.clear();
});

// jsdom has no layout engine; Recharts and Radix need these.
class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= RO as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};
Element.prototype.hasPointerCapture ??= () => false;
