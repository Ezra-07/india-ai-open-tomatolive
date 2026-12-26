import {
  DB,
  pool,
  rows,
  one,
  tx,
  gis,
  event,
  busy,
  fresh,
  metres,
  asNumber,
} from "./db";
import { fail } from "./auth";
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const origin = "ST_SetSRID(ST_MakePoint($3,$2),4326)::geography";
function nearby() {
  const earth = "ll_to_earth(l.lat,l.lng)",
    center = "ll_to_earth($2,$3)";
  const distance = gis
    ? `ST_Distance(l.point,${origin})`
    : `earth_distance(${earth},${center})`;
  const within = gis
    ? `ST_DWithin(l.point,${origin},$4)`
    : `${earth} <@ earth_box(${center},$4) AND ${distance} <= $4`;
  return `SELECT l.rider_id AS id,${distance} AS distance FROM locations l
 WHERE l.space=$1 AND ${fresh} AND ${within}
 AND EXISTS(SELECT FROM slots s WHERE s.rider_id=l.rider_id AND NOT EXISTS
 (SELECT FROM offers f WHERE f.rider_id=s.rider_id AND f.slot=s.slot AND ${busy}))
 AND NOT EXISTS(SELECT FROM offers f WHERE f.order_id=$5 AND f.rider_id=l.rider_id
 AND f.state='EXPIRED' AND f.closed_at>clock_timestamp()-interval '45 seconds')
 ORDER BY distance,l.rider_id`;
}
export async function release(db: DB, id: string, state: string) {
  await db.query(
    `UPDATE offers SET state=$2,closed_at=clock_timestamp() WHERE order_id=$1 AND ${busy}`,
    [id, state],
  );
  await db.query("DELETE FROM jobs WHERE order_id=$1", [id]);
}
export async function acceptOffer(rider: string, id: string) {
  return tx(async (db) => {
    const ref = await one(
      db,
      "SELECT order_id FROM offers WHERE id=$1 AND rider_id=$2",
      [id, rider],
    );
    if (!ref) fail(404, "NOT_FOUND", "Offer not found.");
    const order = await one(db, "SELECT * FROM orders WHERE id=$1 FOR UPDATE", [
      ref.order_id,
    ]);
    await db.query("SELECT id FROM actors WHERE id=$1 FOR UPDATE", [rider]);
    const offer = await one(db, "SELECT * FROM offers WHERE id=$1", [id]);
    if (offer.state === "ACCEPTED" && order.rider_id === rider) return order;
    if (offer.state !== "PENDING" || order.status !== "READY" || order.rider_id)
      fail(
        409,
        offer.state === "EXPIRED" ? "OFFER_EXPIRED" : "OFFER_CLOSED",
        "The offer is no longer active.",
      );
    if (
      !(await one(
        db,
        `SELECT 1 FROM locations l WHERE rider_id=$1 AND ${fresh} FOR SHARE`,
        [rider],
      ))
    )
      fail(409, "OFFLINE", "Send a location update first.");
    const ok = await one(
      db,
      "UPDATE offers SET state='ACCEPTED' WHERE id=$1 AND expires_at>clock_timestamp() RETURNING id",
      [id],
    );
    if (!ok)
      fail(409, "OFFER_EXPIRED", "The 30-second offer window has ended.");
    await db.query("DELETE FROM jobs WHERE order_id=$1", [order.id]);
    const result = await one(
      db,
      "UPDATE orders SET rider_id=$2,assigned_at=clock_timestamp(),dispatch='ASSIGNED' WHERE id=$1 RETURNING *",
      [order.id, rider],
    );
    await event(db, order.id, "ASSIGNED");
    return result;
  });
}
async function later(db: DB, id: string, seconds: number) {
  await db.query(
    "UPDATE jobs SET due=clock_timestamp()+$2::double precision*interval '1 second',failures=0,last_error=null WHERE order_id=$1",
    [id, seconds],
  );
}
export async function dispatchOnce() {
  let current: string | undefined;
  try {
    return await tx(async (db) => {
      // Every operation locks the order before touching an offer, a job or a rider.
      const o = await one(
        db,
        `SELECT o.*,a.lat AS plat,a.lng AS plng FROM jobs j JOIN orders o ON j.order_id=o.id
 JOIN actors a ON a.id=o.restaurant_id WHERE j.due<=statement_timestamp() ORDER BY j.due LIMIT 1 FOR UPDATE OF o SKIP LOCKED`,
      );
      if (!o) return false;
      current = o.id;
      if (o.status !== "READY" || o.rider_id) {
        await db.query("DELETE FROM jobs WHERE order_id=$1", [o.id]);
        return true;
      }
      const pending = await one(
        db,
        `SELECT f.*,f.expires_at<=clock_timestamp() AS overdue,least(extract(epoch from f.expires_at-clock_timestamp()),extract(epoch from l.seen_at+interval '60 seconds'-clock_timestamp())) AS remaining,l.online
 FROM offers f JOIN locations l USING(rider_id) WHERE order_id=$1 AND state='PENDING'`,
        [o.id],
      );
      if (pending) {
        if (pending.online && +pending.remaining > 0) {
          await later(db, o.id, +pending.remaining);
          return true;
        }
        await db.query(
          "UPDATE offers SET state='EXPIRED',closed_at=clock_timestamp() WHERE id=$1",
          [pending.id],
        );
        await event(
          db,
          o.id,
          pending.overdue ? "OFFER_TIMEOUT" : "RIDER_OFFLINE",
        );
      }
      const stats = await one(
        db,
        `SELECT
 (SELECT count(*) FROM orders WHERE space=$1 AND status='READY' AND dispatch='SEARCHING') AS waiting,
 (SELECT count(*) FROM locations l JOIN slots s USING(rider_id) WHERE l.space=$1 AND ${fresh}
 AND NOT EXISTS(SELECT FROM offers f WHERE f.rider_id=s.rider_id AND f.slot=s.slot AND ${busy})) AS available`,
        [o.space],
      );
      const surge =
        process.env.SURGE !== "false" &&
        +stats.waiting > Math.max(2, +stats.available);
      const radius = surge ? 10000 : Math.min(10000, 3000 + o.retries * 3500);
      const candidates = await rows(db, nearby(), [
        o.space,
        o.plat,
        o.plng,
        radius,
        o.id,
      ]);
      for (const c of candidates) {
        // Serialize capacity decisions. Refresh slot availability in a new READ COMMITTED snapshot.
        if (
          !(await one(
            db,
            "SELECT id FROM actors WHERE id=$1 FOR UPDATE SKIP LOCKED",
            [c.id],
          ))
        )
          continue;
        const free = await one(
          db,
          `SELECT s.slot,extract(epoch FROM l.seen_at+interval '60 seconds'-clock_timestamp()) AS until_offline FROM slots s JOIN locations l USING(rider_id)
 WHERE s.rider_id=$1 AND ${fresh} AND NOT EXISTS(SELECT FROM offers f WHERE f.rider_id=s.rider_id AND f.slot=s.slot AND ${busy})
 ORDER BY s.slot LIMIT 1`,
          [c.id],
        );
        if (!free) continue;
        const trips = await rows(
          db,
          `SELECT o.lat,o.lng,o.status,a.lat AS plat,a.lng AS plng FROM offers f
 JOIN orders o ON o.id=f.order_id JOIN actors a ON a.id=o.restaurant_id WHERE f.rider_id=$1 AND f.${busy} ORDER BY f.created_at`,
          [c.id],
        );
        // Group close pickups and drops. A second pickup must not substantially divert an active delivery.
        const pickup = { lat: o.plat, lng: o.plng };
        if (
          trips.some(
            (t) =>
              metres({ lat: t.plat, lng: t.plng }, pickup) > 1800 ||
              metres(o, t) > 3500 ||
              (t.status === "PICKED_UP" && +c.distance > 1000),
          )
        )
          continue;
        await db.query(
          "INSERT INTO offers(order_id,rider_id,slot) VALUES ($1,$2,$3)",
          [o.id, c.id, free.slot],
        );
        await db.query(
          "UPDATE orders SET dispatch='OFFERED',surge=$2 WHERE id=$1",
          [o.id, surge],
        );
        await event(db, o.id, "OFFERED");
        await later(db, o.id, Math.min(30, +free.until_offline));
        return true;
      }
      await db.query(
        "UPDATE orders SET dispatch='SEARCHING',retries=retries+1,surge=$2 WHERE id=$1",
        [o.id, surge],
      );
      if (!o.retries || pending) await event(db, o.id, "NO_RIDERS_AVAILABLE");
      await later(db, o.id, surge ? 1 : Math.min(2 ** o.retries, 3));
      return true;
    });
  } catch (e: any) {
    if (current)
      await pool.query(
        "UPDATE jobs SET failures=failures+1,last_error=$2,due=now()+interval '3 seconds' WHERE order_id=$1",
        [current, e.code || "worker error"],
      );
    throw e;
  }
}
export function startWorkers() {
  const n = asNumber(process.env.WORKER_CONCURRENCY, 4);
  let running = true;
  async function loop() {
    let idle = 0;
    while (running) {
      try {
        if (await dispatchOnce()) {
          idle = 0;
          continue;
        }
        await delay(Math.min(150 + idle++ * 75, 750));
      } catch (e: any) {
        console.error("Dispatch failed", e.message);
        await delay(2000);
      }
    }
  }
  for (let i = 0; i < n; i++) void loop();
  return () => {
    running = false;
  };
}
