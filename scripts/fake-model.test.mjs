import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeModel } from "./fake-model.mjs";

let server;
let base;

beforeEach(async () => {
  server = createFakeModel();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterEach(() => new Promise((resolve) => server.close(resolve)));

const post = (path, body) =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const script = (...replies) => post("/__script", { replies });
const ask = (content = "hi") => post("/chat/completions", { model: "m", messages: [{ role: "user", content }] });
const requests = async () => (await fetch(`${base}/__requests`)).json();

describe("the fake model", () => {
  it("answers each request with the next reply in the script", async () => {
    await script({ text: "First." }, { text: "Second." });
    expect((await (await ask()).json()).choices[0].message.content).toBe("First.");
    expect((await (await ask()).json()).choices[0].message.content).toBe("Second.");
  });

  it("asks for tools, with the arguments as an object or as the model's own text", async () => {
    await script({
      tool_calls: [
        { name: "list_deals", arguments: { stage: "new" } },
        { name: "x", arguments: "{bad" },
      ],
    });
    const { message } = (await (await ask()).json()).choices[0];
    expect(message.content).toBeNull();
    expect(message.tool_calls.map((call) => [call.function.name, call.function.arguments])).toEqual([
      ["list_deals", '{"stage":"new"}'],
      ["x", "{bad"],
    ]);
  });

  it("refuses with a status and a body, as OpenRouter does for a limit", async () => {
    await script({ status: 429, body: { error: { message: "Rate limit exceeded: free-models-per-day." } } });
    const reply = await ask();
    expect(reply.status).toBe(429);
    expect((await reply.json()).error.message).toContain("per-day");
  });

  it("holds a reply back for its delay", async () => {
    await script({ text: "Late.", delay_ms: 150 });
    const started = Date.now();
    await ask();
    expect(Date.now() - started).toBeGreaterThanOrEqual(140);
  });

  it("holds a reply until it is released, and a reset lets it go", async () => {
    await script({ text: "Held.", hold: true }, { text: "Also held.", hold: true });
    let sent = false;
    const first = ask().then((reply) => {
      sent = true;
      return reply;
    });
    await vi.waitFor(async () => expect(await requests()).toHaveLength(1));
    expect(sent).toBe(false);
    await post("/__release", {});
    expect((await (await first).json()).choices[0].message.content).toBe("Held.");
    const second = ask();
    await vi.waitFor(async () => expect(await requests()).toHaveLength(2));
    await post("/__reset", {});
    expect((await (await second).json()).choices[0].message.content).toBe("Also held.");
  });

  it("keeps what it was sent, with the key", async () => {
    await script({ text: "Ok." });
    await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test-key" },
      body: JSON.stringify({ messages: [{ role: "user", content: "Which deals?" }] }),
    });
    expect(await requests()).toEqual([
      { authorization: "Bearer test-key", body: { messages: [{ role: "user", content: "Which deals?" }] } },
    ]);
  });

  it("clears the script and the requests on a reset", async () => {
    await script({ text: "Ok." });
    await ask();
    await post("/__reset", {});
    expect(await requests()).toEqual([]);
    expect((await ask()).status).toBe(500);
  });

  it("answers 500 when the script has run out, and still records the request", async () => {
    const reply = await ask("anything");
    expect(reply.status).toBe(500);
    expect(await requests()).toHaveLength(1);
  });

  it("answers 404 to anything else and 400 to a body that isn't JSON", async () => {
    expect((await fetch(`${base}/nothing`)).status).toBe(404);
    const reply = await fetch(`${base}/__script`, { method: "POST", body: "{" });
    expect(reply.status).toBe(400);
  });
});
