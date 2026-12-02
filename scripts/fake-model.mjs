// A fake OpenRouter for the end-to-end tests (Z19): it answers POST /chat/completions from a script,
// one reply for each request in order, and keeps what it was sent. Node's built-ins only.
//
// A test sets the script with POST /__script, reads the requests with GET /__requests, and clears both
// with POST /__reset. A request that arrives with no reply left gets a 500, so a test that expected
// fewer rounds fails loudly instead of waiting.
//
// A reply in the script is one of:
//   { text }                          the model answers
//   { tool_calls: [{ name, arguments }] }   the model asks for tools, arguments as an object or as text
//   { status, body }                  OpenRouter refuses, as with a 429
// and any of them may have delay_ms, which holds the reply back that long, or hold: true, which holds it
// until POST /__release (or a reset), so a test can send it at the moment it chooses. /__release answers once
// the held replies have been sent.

import { realpathSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

function chatReply(reply) {
  const calls = (reply.tool_calls ?? []).map(({ name, arguments: args }, number) => ({
    id: `call-${number}`,
    type: "function",
    function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args ?? {}) },
  }));
  const message = { role: "assistant", content: reply.text ?? null };
  if (calls.length > 0) message.tool_calls = calls;
  return { choices: [{ message }] };
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : null;
}

function send(response, status, body) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

export function createFakeModel() {
  let script = [];
  let requests = [];
  let held = [];

  async function answer(request, response) {
    requests.push({ authorization: request.headers.authorization ?? null, body: await readBody(request) });
    const reply = script.shift();
    if (!reply) return send(response, 500, { error: { message: "The script ran out." } });
    if (reply.delay_ms) await new Promise((resolve) => setTimeout(resolve, reply.delay_ms));
    if (reply.hold) await new Promise((resolve) => held.push(resolve));
    // A reply held while its caller has gone has nowhere to go, and is dropped.
    if (response.destroyed) return;
    if (reply.status) return send(response, reply.status, reply.body ?? null);
    return send(response, 200, chatReply(reply));
  }

  function release() {
    for (const resolve of held.splice(0)) resolve();
  }

  return createServer(async (request, response) => {
    const { pathname } = new URL(request.url, "http://localhost");
    try {
      if (request.method === "POST" && pathname === "/chat/completions") return await answer(request, response);
      if (request.method === "POST" && pathname === "/__script") {
        script = (await readBody(request)).replies;
        return send(response, 200, { ok: true });
      }
      if (request.method === "GET" && pathname === "/__requests") return send(response, 200, requests);
      if (request.method === "POST" && pathname === "/__release") {
        release();
        await new Promise((resolve) => setImmediate(resolve));
        return send(response, 200, { ok: true });
      }
      if (request.method === "POST" && pathname === "/__reset") {
        script = [];
        requests = [];
        release();
        return send(response, 200, { ok: true });
      }
      return send(response, 404, { error: { message: "Not found." } });
    } catch {
      return send(response, 400, { error: { message: "Bad request." } });
    }
  });
}

// Runs as node scripts/fake-model.mjs <port>, and not when the tests import this file.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  createFakeModel().listen(Number(process.argv[2]), "127.0.0.1");
}
