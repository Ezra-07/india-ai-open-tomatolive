// Black-box checks for a running deployment. Each case creates its own market.
import assert from "node:assert/strict";
import {
  accept,
  api,
  near,
  offers,
  ping,
  ready,
  seed,
  send,
  sleep,
  status,
  until,
} from "./client.mjs";

assert.ok(
  process.env.WEBHOOK_SECRET,
  "Set the target service's mock webhook key",
);
const nextOffer = (r) => until(async () => (await offers(r))[0], 15000);
async function deliver(r, id) {
  await status(r, id, "PICKED_UP");
  await status(r, id, "DELIVERED");
}

async function batch() {
  const team = await seed(1, 2);
  const [r] = team.riders;
  await ping(r);
  const orders = [];
  for (const customer of team.customers) {
    const order = await ready(team, customer);
    const offer = await nextOffer(r);
    assert.equal(offer.order_id, order.id);
    assert.equal((await accept(r, offer)).rider_id, r.id);
    orders.push(order);
  }
  const { orders: active } = await api("orders", r);
  assert.equal(
    active.filter((o) => o.status === "READY" && o.rider_id === r.id).length,
    2,
  );
  for (const o of orders) await status(r, o.id, "PICKED_UP");
  for (const o of orders) await status(r, o.id, "DELIVERED");
  console.log("Two concurrent deliveries shared one rider.");
}

async function surge() {
  const team = await seed(1, 1);
  const [r] = team.riders;
  // Roughly 8.8 km from the kitchen, beyond the initial 3 km radius.
  await ping(r, { ...near, lat: near.lat + 0.08 });
  const orders = await Promise.all([ready(team), ready(team), ready(team)]);
  try {
    const offer = await nextOffer(r);
    const snapshot = await api("orders/" + offer.order_id, team.customers[0]);
    assert.equal(snapshot.surge, true);
    assert.equal(snapshot.dispatch, "OFFERED");
    console.log("Surge reached a rider beyond the normal initial radius.");
  } finally {
    for (const o of orders)
      await status(team.restaurants[0], o.id, "CANCELLED");
  }
}

async function rateLimit() {
  const [first, second] = (await seed()).riders;
  for (let i = 0; i < 100; i++) await ping(first);
  const blocked = await send("riders/" + first.id + "/location", first, near);
  assert.equal(blocked.status, 429);
  assert.equal((await blocked.json()).error.code, "RATE_LIMIT");
  await ping(second);
  console.log("Location 101 returned 429. Another rider could still update.");
}

async function expiry() {
  const team = await seed();
  const [closest, next] = team.riders;
  await ping(closest);
  await ping(next, { ...near, lat: near.lat + 0.005 });
  const order = await ready(team);
  const first = await nextOffer(closest);
  assert.equal(first.order_id, order.id);
  assert.equal((await offers(next)).length, 0);
  await sleep(30000);
  const second = await nextOffer(next);
  assert.equal(second.order_id, order.id);
  const late = await send(
    "riders/" + closest.id + "/offers/" + first.offer_id + "/accept",
    closest,
    {},
  );
  assert.equal(late.status, 409);
  assert.equal((await late.json()).error.code, "OFFER_EXPIRED");
  assert.equal((await accept(next, second)).rider_id, next.id);
  await deliver(next, order.id);
  console.log(
    "Expired acceptance returned 409. The next rider delivered the order.",
  );
}

await batch();
await surge();
await rateLimit();
await expiry();
