import {
  seed,
  ready,
  near,
  ping,
  offers,
  accept,
  status,
  api,
  sleep,
} from "./client.mjs";
import assert from "node:assert/strict";
const count = Number(process.argv[2] || 200),
  seconds = Number(process.argv[3] || 20),
  size = 100;
const a = await seed(size, 2, 10);
const accepted = new Map(),
  loads = new Map(),
  latencies = [],
  orders = [],
  problems = [];
const active = new Set();
let peak = 0,
  duplicates = 0,
  overflow = 0,
  pings = 0,
  delivered = 0,
  done = false;
const move = async (r, i) => {
  const angle = i * 2.4 + Date.now() / 55000,
    dist = 0.002 + 0.012 * ((i % 20) / 20);
  await ping(r, {
    lat: near.lat + dist * Math.sin(angle),
    lng: near.lng + dist * Math.cos(angle),
  });
  pings++;
};
async function batch(items, fn, n = 16) {
  const copy = items.slice();
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (copy.length) await fn(copy.shift());
    }),
  );
}
const keep = (p) => {
  active.add(p);
  p.catch((e) => problems.push(e.message)).finally(() => active.delete(p));
};
async function ride(r, offer) {
  const order = await accept(r, offer);
  if (accepted.has(order.id)) duplicates++;
  accepted.set(order.id, r.id);
  latencies.push(new Date(order.assigned_at) - new Date(order.ready_at));
  const load = (loads.get(r.id) || 0) + 1;
  loads.set(r.id, load);
  peak = Math.max(peak, load);
  if (load > r.capacity) overflow++;
  await sleep(3500);
  await status(r, order.id, "PICKED_UP");
  await sleep(5000);
  await status(r, order.id, "DELIVERED");
  delivered++;
  loads.set(r.id, loads.get(r.id) - 1);
}
await batch(a.riders, (r) => move(r, a.riders.indexOf(r)));
const start = Date.now();
const loops = a.riders.map(async (r, i) => {
  await sleep(i * 8);
  let last = start;
  while (!done) {
    try {
      if (Date.now() - last >= 4850) {
        await move(r, i);
        last = Date.now();
      }
      for (const offer of await offers(r))
        if (!accepted.has(offer.order_id)) keep(ride(r, offer));
    } catch (e) {
      problems.push(e.message);
    }
    await sleep(950);
  }
});
for (let i = 0; i < count; i++) {
  await sleep(Math.max(0, start + (seconds * 1000 * i) / count - Date.now()));
  keep(
    ready(a, a.customers[i % a.customers.length]).then((o) => orders.push(o)),
  );
}
while (delivered < count && Date.now() < start + seconds * 1000 + 50000)
  await sleep(400);
done = true;
await Promise.all(loops);
await Promise.allSettled([...active]);
const result = (await api("orders", a.restaurants[0])).orders;
assert.equal(result.length, count);
for (const o of result)
  if (accepted.get(o.id) !== o.rider_id || o.status !== "DELIVERED")
    problems.push("Final assignment mismatch " + o.id);
latencies.sort((a, b) => a - b);
const stats = {
  orders: orders.length,
  riders: size,
  duration_seconds: seconds,
  wall_seconds: Math.round((Date.now() - start) / 1000),
  pings,
  delivered,
  unique_assignments: accepted.size,
  duplicate_assignments: duplicates,
  capacity_violations: overflow,
  peak_rider_load: peak,
  ready_to_accept_p50_ms: latencies[Math.floor(latencies.length * 0.5)],
  ready_to_accept_p95_ms: latencies[Math.floor(latencies.length * 0.95)],
  errors: problems.length,
};
console.log(JSON.stringify(stats, null, 2));
if (problems.length) console.error(problems.slice(0, 5));
assert.equal(overflow + duplicates + problems.length, 0);
assert.equal(delivered, count);
