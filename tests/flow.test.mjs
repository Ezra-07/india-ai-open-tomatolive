import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import {
  seed,
  send,
  api,
  place,
  ready,
  ping,
  status,
  near,
  signed,
  until,
  accept,
  offers,
} from "../scripts/client.mjs";
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
after(() => pool.end());
const rejected = async (code, ...args) => {
  const r = await send(...args);
  assert.equal(r.status, code);
  assert.ok((await r.json()).error.code);
};
test("auth, validation, idempotency during contention and signed exact payment bytes", async () => {
  const a = await seed(),
    key = randomUUID(),
    [c, other] = a.customers,
    shop = a.restaurants[0];
  await rejected(401, "orders");
  await rejected(403, "orders", shop, {});
  await rejected(400, "orders", c, {});
  await rejected(400, "riders/" + a.riders[0].id + "/location", a.riders[0], {
    lat: 190,
    lng: 0,
  });
  const all = await Promise.all(
    Array.from({ length: 15 }, () => place(a, key)),
  );
  assert.equal(new Set(all.map((o) => o.id)).size, 1);
  const o = all[0],
    path = "orders/" + o.id;
  await rejected(
    409,
    "orders",
    c,
    { restaurant_id: shop.id, total: 123 },
    { "Idempotency-Key": key },
  );
  await rejected(403, path, other);
  await rejected(403, path + "/track", other);
  await rejected(403, "support/ask", other, {
    order_id: o.id,
    question: "Where is it?",
  });
  await rejected(409, path + "/status", shop, { status: "ACCEPTED" });
  await rejected(409, path + "/status", shop, { status: "READY" });
  await rejected(401, ...signed(o, 1234567890));
  const message = signed(o);
  await rejected(401, message[0], null, message[2] + " ", message[3]);
  await rejected(409, ...signed({ ...o, total: 200 }));
  const results = await Promise.all([send(...message), send(...message)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  await rejected(409, ...signed(o));
  await status(shop, o.id, "ACCEPTED");
  await status(c, o.id, "CANCELLED");
  assert.equal((await api(path, c)).payment, "REFUND_PENDING");
  await rejected(409, path + "/status", shop, { status: "READY" });
});
test(
  "nearest fresh rider, accepted once, SSE movement, support and final delivery",
  { timeout: 15000 },
  async () => {
    const a = await seed(3),
      [r, other, silent] = a.riders,
      c = a.customers[0];
    await Promise.all([
      ping(r, { ...near, lat: near.lat + 0.001 }),
      ping(other, { ...near, lat: near.lat + 0.009 }),
      ping(silent),
    ]);
    await pool.query(
      "UPDATE locations SET seen_at=now()-interval '61 seconds' WHERE rider_id=$1",
      [silent.id],
    );
    const o = await ready(a),
      path = "orders/" + o.id;
    const offer = await until(async () => (await offers(r))[0]);
    assert.equal(offer.order_id, o.id);
    assert.deepEqual(await offers(silent), []);
    await rejected(
      404,
      "riders/" + other.id + "/offers/" + offer.offer_id + "/accept",
      other,
      {},
    );
    await Promise.all(Array.from({ length: 10 }, () => accept(r, offer)));
    const controller = new AbortController();
    const stream = await send(
      path + "/track",
      c,
      undefined,
      {},
      controller.signal,
    );
    try {
      const reader = stream.body.getReader();
      await reader.read();
      await status(r, o.id, "PICKED_UP");
      await ping(r, { lat: 12.9777, lng: 77.5951 });
      let text = "";
      await until(async () => {
        text += new TextDecoder().decode((await reader.read()).value);
        return text.includes("12.9777");
      });
      assert.match(text, /PICKED_UP/);
    } finally {
      controller.abort();
    }
    const current = await api(path, c);
    assert.equal(current.events.filter((e) => e.kind === "ASSIGNED").length, 1);
    assert.ok(current.eta_minutes > 0);
    for (const [question, tool] of [
      ["Where is my order?", "get_order"],
      ["Why is it late?", "explain_delay"],
    ]) {
      const answer = await api("support/ask", c, { question, order_id: o.id });
      assert.equal(answer.tools[0], tool);
      assert.equal(answer.order_status, "PICKED_UP");
    }
    await status(r, o.id, "DELIVERED");
    await rejected(409, path + "/status", r, { status: "PICKED_UP" });
  },
);
test("racing jobs cannot exceed two slots, cancellation releases a reservation", async () => {
  const a = await seed(1),
    r = a.riders[0];
  await ping(r);
  const orders = await Promise.all(Array.from({ length: 9 }, () => ready(a)));
  const pending = await until(async () => {
    const p = await offers(r);
    return p.length === 2 ? p : null;
  });
  await Promise.all([
    accept(r, pending[0]),
    status(a.restaurants[0], pending[1].order_id, "CANCELLED"),
  ]);
  const extra = await until(async () => (await offers(r))[0]);
  await accept(r, extra);
  assert.equal(
    (await api("orders", r)).orders.filter((o) => o.status === "READY").length,
    2,
  );
  assert.equal((await offers(r)).length, 0);
  await Promise.all(
    orders.map((o) =>
      status(a.restaurants[0], o.id, "CANCELLED").catch((e) => {
        if (o.id !== pending[1].order_id) throw e;
      }),
    ),
  );
});
test("an overdue offer fails even with the expiry job delayed, then moves to the next rider", async () => {
  const a = await seed(2, 1),
    [r, next] = a.riders;
  await ping(r);
  await ping(next, { ...near, lng: near.lng + 0.005 });
  const o = await ready(a),
    offer = await until(async () => (await offers(r))[0]);
  await pool.query(
    "UPDATE offers SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
    [offer.offer_id],
  );
  await rejected(
    409,
    "riders/" + r.id + "/offers/" + offer.offer_id + "/accept",
    r,
    {},
  );
  await pool.query("UPDATE jobs SET due=now() WHERE order_id=$1", [o.id]);
  const second = await until(async () => (await offers(next))[0]);
  await accept(next, second);
  await rejected(
    409,
    "riders/" + r.id + "/offers/" + offer.offer_id + "/accept",
    r,
    {},
  );
  assert.equal((await api("orders/" + o.id, a.customers[0])).rider_id, next.id);
  await status(a.restaurants[0], o.id, "CANCELLED");
});

test("cancel and accept in parallel leave no slot occupied, never reassign a closed order", async () => {
  const a = await seed(1, 1),
    r = a.riders[0];
  await ping(r);
  const order = await ready(a),
    offer = await until(async () => (await offers(r))[0]);
  const [cancel, accepted] = await Promise.all([
    status(a.restaurants[0], order.id, "CANCELLED"),
    send("riders/" + r.id + "/offers/" + offer.offer_id + "/accept", r, {}),
  ]);
  assert.equal(cancel.status, "CANCELLED");
  assert([201, 409].includes(accepted.status));
  assert.equal(
    (await api("orders/" + order.id, a.customers[0])).status,
    "CANCELLED",
  );
  const count = await pool.query(
    "SELECT count(*) FROM offers WHERE order_id=$1 AND state IN ('ACCEPTED','PENDING')",
    [order.id],
  );
  assert.equal(+count.rows[0].count, 0);
  const next = await ready(a);
  assert.equal(
    (await until(async () => (await offers(r))[0])).order_id,
    next.id,
  );
  await status(a.restaurants[0], next.id, "CANCELLED");
});
test("sessions isolate admins, menu prices and rider access", async () => {
  const a = await api("demo", null, {}),
    b = await api("demo", null, {});
  const c = a.customers[0],
    shop = a.restaurants[0],
    r = a.riders[0];
  const body = {
    restaurant_id: shop.id,
    items: [{ id: shop.menu[0].id, quantity: 2, unit_price: 1 }],
  };
  const o = await api("orders", c, body, { "Idempotency-Key": randomUUID() });
  assert.equal(o.total, 2 * shop.menu[0].price);
  await rejected(403, "ops", r);
  await rejected(404, "orders/" + o.id, b.admins[0]);
  await rejected(403, "orders/" + o.id + "/status", r, { status: "ACCEPTED" });
  await rejected(404, "orders", b.customers[0], body, {
    "Idempotency-Key": randomUUID(),
  });
  assert.equal((await api("ops", a.admins[0])).orders[0].id, o.id);
  await status(c, o.id, "CANCELLED");
  await api(...signed(o));
  assert.equal((await api("orders/" + o.id, c)).payment, "REFUND_PENDING");
});
test("a newer ping wins, an offline rider loses pending offers", async () => {
  const a = await seed(2, 1),
    [r, s] = a.riders;
  await ping(r);
  await rejected(409, "riders/" + r.id + "/location", r, {
    ...near,
    timestamp: Date.now() - 5000,
  });
  await ping(s, { ...near, lng: near.lng + 0.003 });
  const o = await ready(a);
  await until(async () => (await offers(r))[0]);
  await ping(r, { ...near, online: false });
  const reassigned = await until(async () => (await offers(s))[0]);
  assert.equal(reassigned.order_id, o.id);
  const result = await api("support/ask", a.customers[0], {
    order_id: o.id,
    question: "why is it late?",
  });
  assert.equal(result.delay_reason, "RIDER_OFFLINE");
  await status(a.restaurants[0], o.id, "CANCELLED");
});
test("a third nearby READY order activates surge when there are no riders", async () => {
  const a = await seed(0);
  const all = await Promise.all([ready(a), ready(a), ready(a)]);
  await until(async () =>
    (await api("orders", a.restaurants[0])).orders.some((o) => o.surge),
  );
  for (const o of all) await status(a.restaurants[0], o.id, "CANCELLED");
});

test("compatible pickups share the same route, distant destinations wait for capacity", async () => {
  const a = await seed(1, 2),
    r = a.riders[0],
    shop = a.restaurants[0],
    c = a.customers[0];
  await ping(r);
  const one = await ready(a);
  await accept(r, await until(async () => (await offers(r))[0]));
  const two = await ready(a);
  await accept(r, await until(async () => (await offers(r))[0]));
  assert.equal((await api("orders/" + two.id, c)).rider_id, r.id);
  await status(shop, two.id, "CANCELLED");
  const far = await api(
    "orders",
    c,
    {
      restaurant_id: shop.id,
      total: 10000,
      delivery_location: { ...near, lat: near.lat + 0.08 },
    },
    { "Idempotency-Key": randomUUID() },
  );
  await api(...signed(far));
  await status(shop, far.id, "ACCEPTED");
  await status(shop, far.id, "READY");
  await until(async () => (await api("orders/" + far.id, c)).retries > 0);
  assert.equal((await offers(r)).length, 0);
  await status(r, one.id, "PICKED_UP");
  await status(r, one.id, "DELIVERED");
  const offer = await until(async () => (await offers(r))[0]);
  assert.equal(offer.order_id, far.id);
  await status(shop, far.id, "CANCELLED");
});
test("location rate limits stay scoped to one rider", async () => {
  const [first, second] = (await seed()).riders;
  for (let i = 0; i < 100; i++) await ping(first);
  await rejected(429, "riders/" + first.id + "/location", first, near);
  await ping(second);
});
