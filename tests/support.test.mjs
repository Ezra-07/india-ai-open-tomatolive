import test, { beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { tsImport } from "tsx/esm/api";
const { chooseTool } = await tsImport("../src/intent.ts", import.meta.url);
const { default: worker } = await tsImport("../ai/worker.js", import.meta.url);

const original = process.env;
const account = randomBytes(16).toString("hex");
const key = randomBytes(16).toString("hex");
beforeEach(() => {
  process.env = {
    ...original,
    CLOUDFLARE_ACCOUNT_ID: account,
    WORKERS_AI_TOKEN: key,
  };
  delete process.env.AI_ROUTER_TOKEN;
  delete process.env.AI_ROUTER_URL;
});
afterEach(() => {
  process.env = original;
});

test("Cloudflare receives the question and two parameterless tools, only the selected name returns", async (t) => {
  const question = "How long until it arrives?";
  const f = t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      success: true,
      result: {
        response: "Untrusted text",
        tool_calls: [
          {
            name: "get_order",
            arguments: { order_id: "other", status: "DELIVERED" },
          },
        ],
      },
    }),
  );
  assert.deepEqual(await chooseTool(question), {
    tool: "get_order",
    model: "workers-ai",
  });
  assert.equal(f.mock.callCount(), 1);
  const [url, options] = f.mock.calls[0].arguments;
  assert.equal(
    url,
    "https://api.cloudflare.com/client/v4/accounts/" +
      account +
      "/ai/run/@cf/ibm-granite/granite-4.0-h-micro",
  );
  assert.equal(options.headers.Authorization, "Bearer " + key);
  assert.equal(options.redirect, "error");
  const input = JSON.parse(options.body);
  assert.deepEqual(input.messages[1], { role: "user", content: question });
  assert.deepEqual(
    input.tools.map((t) => t.function.name),
    ["get_order", "explain_delay"],
  );
  for (const tool of input.tools)
    assert.deepEqual(tool.function.parameters.properties, {});
  assert.ok(!options.body.includes(key));
});

test("a chat-completion tool call selects explain_delay and ignores free text", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      success: true,
      result: {
        choices: [
          {
            message: {
              content: "Delivered",
              tool_calls: [{ function: { name: "explain_delay" } }],
            },
          },
        ],
      },
    }),
  );
  assert.deepEqual(await chooseTool("What's the hold-up?"), {
    tool: "explain_delay",
    model: "workers-ai",
  });
});

test("invalid, ambiguous, throttled and timed out model responses use local support", async (t) => {
  const responses = [
    Response.json({ result: { tool_calls: [{ name: "cancel_order" }] } }),
    Response.json({
      result: {
        tool_calls: [{ name: "get_order" }, { name: "explain_delay" }],
      },
    }),
    Response.json({
      success: false,
      result: { tool_calls: [{ name: "get_order" }] },
    }),
    Response.json({ result: { response: "It was delivered" } }),
    new Response("Over quota", { status: 429 }),
    new Response("invalid JSON"),
    new DOMException("Deadline", "TimeoutError"),
  ];
  t.mock.method(globalThis, "fetch", async () => {
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  });
  for (const _ of [...responses]) {
    assert.deepEqual(await chooseTool("Why is it late?"), {
      tool: "explain_delay",
      model: "local-bayes",
    });
  }
  assert.equal(responses.length, 0);
});

test("the private Worker checks its token and uses the shared allowlist", async () => {
  const env = {
    AI_ROUTER_TOKEN: key,
    AI: {
      run: async () => ({ tool_calls: [{ function: { name: "get_order" } }] }),
    },
  };
  function request(auth) {
    return new Request("https://example.invalid", {
      method: "POST",
      headers: { Authorization: "Bearer " + auth },
      body: JSON.stringify({ question: "Where is my order?" }),
    });
  }
  assert.equal((await worker.fetch(request("wrong"), env)).status, 403);
  const authorized = await worker.fetch(request(key), env);
  assert.deepEqual(await authorized.json(), { tool: "get_order" });
  env.AI.run = async () => ({ tool_calls: [{ name: "update_order" }] });
  assert.deepEqual(await (await worker.fetch(request(key), env)).json(), {
    tool: null,
  });
});

test("an unconfigured service makes no external calls", async (t) => {
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.WORKERS_AI_TOKEN;
  const f = t.mock.method(globalThis, "fetch", async () => {
    throw Error("Unexpected contact");
  });
  assert.deepEqual(await chooseTool("Where is my order?"), {
    tool: "get_order",
    model: "local-bayes",
  });
  assert.equal(f.mock.callCount(), 0);
});

test("concurrent preset questions share only the pending model call", async (t) => {
  const f = t.mock.method(globalThis, "fetch", async (_, options) => {
    const { messages } = JSON.parse(options.body);
    const name =
      messages[1].content === "Why is it late?" ? "explain_delay" : "get_order";
    return Response.json({ result: { tool_calls: [{ name }] } });
  });
  const status = "Where is my order?";
  const delay = "Why is it late?";
  const results = await Promise.all(
    [status, delay, status, delay].map(chooseTool),
  );
  assert.deepEqual(
    results.map((r) => r.tool),
    ["get_order", "explain_delay", "get_order", "explain_delay"],
  );
  assert.ok(results.every((r) => r.model === "workers-ai"));
  assert.equal(f.mock.callCount(), 2);
  await chooseTool(status);
  assert.equal(f.mock.callCount(), 3);
  const custom = "How far is the rider from my door?";
  await Promise.all([chooseTool(custom), chooseTool(custom)]);
  assert.equal(f.mock.callCount(), 5);
});

test("a failed preset selection is released before the next question", async (t) => {
  let available = false;
  const f = t.mock.method(globalThis, "fetch", async () => {
    if (!available) throw new DOMException("Timeout", "TimeoutError");
    return Response.json({
      result: { tool_calls: [{ name: "explain_delay" }] },
    });
  });
  const question = "Why is it late?";
  const first = await Promise.all([chooseTool(question), chooseTool(question)]);
  assert.ok(
    first.every((r) => r.model === "local-bayes" && r.tool === "explain_delay"),
  );
  assert.equal(f.mock.callCount(), 1);
  available = true;
  assert.deepEqual(await chooseTool(question), {
    tool: "explain_delay",
    model: "workers-ai",
  });
  assert.equal(f.mock.callCount(), 2);
});
