import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  seed,
  ready,
  ping,
  offers,
  accept,
  status,
  near,
  until,
  api,
  send,
  base,
} from "./client.mjs";
assert.equal(
  base,
  "http://127.0.0.1:3101",
  "This check uses the local Compose environment only",
);
const compose = (...args) =>
  new Promise((resolve, reject) =>
    execFile("docker", ["compose", ...args], (e) =>
      e ? reject(e) : resolve(),
    ),
  );
const a = await seed(2, 1);
const [first, second] = a.riders;
await ping(first);
await ping(second, { lat: near.lat + 0.002, lng: near.lng });
const heartbeat = setInterval(
  () =>
    Promise.all([
      ping(first),
      ping(second, { lat: near.lat + 0.002, lng: near.lng }),
    ]).catch(console.error),
  5000,
);
try {
  let o;
  await compose("stop", "worker");
  try {
    o = await ready(a);
    assert.equal(o.status, "READY");
    assert.equal((await offers(first)).length, 0);
    console.log("API committed READY with worker offline.");
  } finally {
    await compose("start", "worker");
  }
  const offer = await until(async () => (await offers(first))[0], 10000);
  const start = Date.now();
  const next = await until(async () => (await offers(second))[0], 38000);
  const elapsed = Date.now() - start;
  assert.equal(next.order_id, o.id);
  assert(elapsed >= 29500 && elapsed < 38000);
  const late = await send(
    "riders/" + first.id + "/offers/" + offer.offer_id + "/accept",
    first,
    {},
  );
  assert.equal(late.status, 409);
  const check = await api("support/ask", a.customers[0], {
    order_id: o.id,
    question: "Why is my order late?",
  });
  assert.equal(check.delay_reason, "OFFER_TIMEOUT");
  await accept(second, next);
  await status(second, o.id, "PICKED_UP");
  await status(second, o.id, "DELIVERED");
  console.log({
    worker_recovered: true,
    reoffered_ms: elapsed,
    late_status: late.status,
    tool: check.tools[0],
    cause: check.delay_reason,
  });
} finally {
  clearInterval(heartbeat);
}
