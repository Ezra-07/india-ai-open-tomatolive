// HTTP-only check for a fresh deployment. Uses no existing accounts or database connection.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  accept,
  api,
  base,
  near,
  offers,
  ping,
  place,
  seed,
  send,
  signed,
  status,
  until,
} from "./client.mjs";

const routes = [
  ["post", "/api/eval/actors"],
  ["post", "/api/orders", "Idempotency-Key"],
  ["post", "/api/orders/{id}/status"],
  ["post", "/api/riders/{id}/location"],
  ["get", "/api/riders/{id}/offers"],
  ["post", "/api/riders/{id}/offers/{offerId}/accept"],
  ["get", "/api/orders/{id}"],
  ["get", "/api/orders/{id}/track"],
  ["post", "/api/payments/webhook", "X-Signature"],
  ["post", "/api/support/ask"],
];
async function publicPage(path) {
  const r = await fetch(base + path, { signal: AbortSignal.timeout(15000) });
  assert.equal(r.status, 200, path);
  return r;
}
assert.ok(process.env.WEBHOOK_SECRET, "Set the test service's WEBHOOK_SECRET");
assert.match(await (await publicPage("/")).text(), /Tomato Live/i);
assert.match(await (await publicPage("/docs")).text(), /swagger-ui/i);
assert.equal((await api("health")).status, "ok");
const doc = await (await publicPage("/docs-json")).json();
for (const [verb, path, header] of routes) {
  const op = doc.paths[path]?.[verb];
  assert.ok(op, verb + " " + path);
  if (header) {
    const names = op.parameters
      .filter((p) => p.in === "header")
      .map((p) => p.name);
    assert.deepEqual(names, [header]);
  }
}
console.log("Public app, health, OpenAPI routes and headers passed.");

const team = await seed(1, 2, 1);
const [c] = team.customers,
  [shop] = team.restaurants,
  [r] = team.riders;
assert.equal(r.capacity, 2);
assert.ok([c, shop, r].every((a) => a.id && a.token));
const key = randomUUID();
const order = await place(team, key);
const path = "orders/" + order.id;
assert.equal(order.total, 34900);
assert.equal(order.status, "PLACED");
assert.equal((await place(team, key)).id, order.id);
assert.equal(
  (await send(path + "/status", shop, { status: "ACCEPTED" })).status,
  409,
);
const message = signed(order);
assert.equal(
  (await send(message[0], null, message[2] + " ", message[3])).status,
  401,
);
assert.equal((await api(...message)).payment, "PAID");
assert.equal((await send(...message)).status, 409);
await status(shop, order.id, "ACCEPTED");
await ping(r);
await status(shop, order.id, "READY");
const offer = await until(async () => (await offers(r))[0], 15000);
assert.equal(offer.order_id, order.id);
assert.ok(offer.offer_id);
assert.equal((await accept(r, offer)).rider_id, r.id);
console.log(
  "Role access, order retry, payment, queue and rider assignment passed.",
);

const stream = new AbortController();
const deadline = setTimeout(() => stream.abort(), 25000);
try {
  const res = await send(path + "/track", c, undefined, {}, stream.signal);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /^text\/event-stream/);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  async function frame(matches) {
    for (;;) {
      const end = buffer.indexOf("\n\n");
      if (end === -1) {
        const { value, done } = await reader.read();
        assert.ok(!done, "Tracking stream closed early");
        buffer += value;
        continue;
      }
      const item = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (item.startsWith("data:")) {
        const snapshot = JSON.parse(item.slice(5));
        assert.equal(snapshot.id, order.id);
        if (matches(snapshot)) return snapshot;
      }
    }
  }
  await frame((s) => s.status === "READY" && s.rider_id === r.id);
  await status(r, order.id, "PICKED_UP");
  const lat = near.lat + 0.004;
  await ping(r, { ...near, lat });
  const trip = await frame(
    (s) => s.status === "PICKED_UP" && s.rider_location?.lat === lat,
  );
  assert.ok(trip.eta_minutes > 0);
  for (const [question, tool] of [
    ["Where is my order?", "get_order"],
    ["Why is it late?", "explain_delay"],
  ]) {
    const response = await api("support/ask", c, {
      order_id: order.id,
      question,
    });
    assert.deepEqual(response.tools, [tool]);
    assert.equal(response.order_status, trip.status);
    if (process.env.EXPECT_REMOTE_AI === "true")
      assert.equal(
        response.model,
        "workers-ai",
        tool + " used the local fallback",
      );
    console.log(tool, response.model);
  }
  await status(r, order.id, "DELIVERED");
  const final = await frame((s) => s.status === "DELIVERED");
  assert.equal(final.eta_minutes, 0);
  assert.equal((await api(path, c)).status, "DELIVERED");
  console.log("Live movement, ETA, both support tools and delivery passed.");
} finally {
  clearTimeout(deadline);
  stream.abort();
}
