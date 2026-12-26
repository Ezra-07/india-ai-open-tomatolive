// Stress the waiting queue without completing deliveries. Run only in a test deployment.
import {
  seed,
  ping,
  ready,
  status,
  api,
  offers,
  accept,
  near,
  until,
} from "./client.mjs";
import assert from "node:assert/strict";
const actors = await seed(100, 2, 10),
  shop = actors.restaurants[0];
async function batch(values, fn) {
  let next = 0;
  await Promise.all(
    Array.from({ length: 18 }, async () => {
      while (next < values.length) await fn(values[next++]);
    }),
  );
}
const pulse = () => batch(actors.riders, (r) => ping(r, near));
await pulse();
const heartbeat = setInterval(() => pulse().catch(console.error), 5000);
const list = async () => (await api("orders", shop)).orders;
try {
  await batch([...Array(300).keys()], (i) =>
    ready(actors, actors.customers[i % 10]),
  );
  await until(
    async () =>
      (await list()).filter((o) => o.dispatch === "OFFERED").length === 200,
    20000,
  );
  const active = new Set();
  await batch(actors.riders, async (r) => {
    const group = await offers(r);
    assert.equal(group.length, 2);
    for (const o of group) {
      assert(!active.has(o.order_id));
      active.add(o.order_id);
    }
    await Promise.all(group.map((o) => accept(r, o)));
  });
  const all = await list();
  const assigned = all.filter((o) => o.rider_id);
  const waiting = all.filter((o) => o.dispatch === "SEARCHING");
  assert.equal(assigned.length, 200);
  assert.equal(waiting.length, 100);
  const peak = Math.max(
    ...Object.values(Object.groupBy(assigned, (o) => o.rider_id)).map(
      (v) => v.length,
    ),
  );
  assert.equal(peak, 2);
  await status(shop, assigned[0].id, "CANCELLED");
  const reassigned = await until(
    async () => (await list()).find((o) => o.dispatch === "OFFERED"),
    12000,
  );
  assert(waiting.some((o) => o.id === reassigned.id));
  console.log(
    JSON.stringify({
      ready: all.length,
      assigned: assigned.length,
      waiting: waiting.length,
      peak,
      slot_reused: true,
    }),
  );
} finally {
  clearInterval(heartbeat);
  await batch(
    (await list()).filter((o) => !o.finished_at),
    (o) => status(shop, o.id, "CANCELLED"),
  );
}
