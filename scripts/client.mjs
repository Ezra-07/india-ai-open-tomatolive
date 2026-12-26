import "dotenv/config";
import { createHmac, randomUUID } from "node:crypto";
export const base =
  process.env.BASE_URL || "http://127.0.0.1:" + (process.env.PORT || 3100);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const near = { lat: 12.9716, lng: 77.5946 };
export function send(
  path,
  user,
  body,
  headers = {},
  signal = AbortSignal.timeout(15000),
) {
  return fetch(base + "/api/" + path, {
    signal,
    headers: {
      ...(user ? { Authorization: "Bearer " + user.token } : {}),
      "content-type": "application/json",
      ...headers,
    },
    method: body === undefined ? "GET" : "POST",
    body:
      body === undefined
        ? undefined
        : typeof body === "string"
          ? body
          : JSON.stringify(body),
  });
}
export async function api(...args) {
  const r = await send(...args);
  const data = await r.json();
  if (!r.ok) throw Error(args[0] + " " + r.status + " " + JSON.stringify(data));
  return data;
}
export const seed = (riders = 2, capacity = 2, customers = 2) =>
  api("eval/actors", null, {
    riders,
    restaurants: 1,
    customers,
    near,
    rider_capacity: capacity,
  });
export const ping = (r, p = near) => api("riders/" + r.id + "/location", r, p);
export const offers = async (r) =>
  (await api("riders/" + r.id + "/offers", r)).offers;
export const accept = (r, o) =>
  api("riders/" + r.id + "/offers/" + o.offer_id + "/accept", r, {});
export const place = (a, key = randomUUID(), customer = a.customers[0]) =>
  api(
    "orders",
    customer,
    {
      restaurant_id: a.restaurants[0].id,
      total: 34900,
      delivery_location: { lat: near.lat + 0.01, lng: near.lng + 0.01 },
    },
    { "Idempotency-Key": key },
  );
export const status = (u, id, status) =>
  api("orders/" + id + "/status", u, { status });
export function signed(o, t = Math.floor(Date.now() / 1000)) {
  const body = JSON.stringify(
    {
      id: randomUUID(),
      type: "payment.succeeded",
      data: { order_id: o.id, amount: o.total },
    },
    null,
    2,
  );
  if (!process.env.WEBHOOK_SECRET)
    throw Error("Set WEBHOOK_SECRET for this test environment.");
  const v = createHmac("sha256", process.env.WEBHOOK_SECRET)
    .update(t + "." + body)
    .digest("hex");
  return [
    "payments/webhook",
    null,
    body,
    { "X-Signature": "t=" + t + ",v1=" + v },
  ];
}
export async function ready(a, customer = a.customers[0]) {
  const o = await place(a, randomUUID(), customer);
  await api(...signed(o));
  await status(a.restaurants[0], o.id, "ACCEPTED");
  return status(a.restaurants[0], o.id, "READY");
}
export async function until(fn, ms = 6500) {
  const end = Date.now() + ms;
  do {
    const result = await fn();
    if (result) return result;
    await sleep(80);
  } while (Date.now() < end);
  throw Error("Timed out waiting for " + fn);
}
