import { Controller, Get, Post, Param, Body, Res } from "@nestjs/common";
import { ApiTags, ApiBearerAuth, ApiProduces } from "@nestjs/swagger";
import { Response } from "express";
import { z } from "zod";
import { roles, who, User, uuid, fail } from "./auth";
import { permitted } from "./orders";
import { one, pool, rows, metres, bus, fresh, tx } from "./db";
import { chooseTool } from "./intent";
const minutes = (t: any) =>
  Math.floor((Date.now() - new Date(t).getTime()) / 60000);
export function delayReason(o: any) {
  if (o.finished_at) return null;
  if (o.rider_id && !o.live) return "RIDER_OFFLINE";
  if (o.status === "PLACED" && o.payment === "PENDING")
    return "PAYMENT_PENDING";
  if (["PLACED", "ACCEPTED"].includes(o.status) && minutes(o.created_at) > 15)
    return "RESTAURANT_DELAY";
  if (o.status === "READY" && !o.rider_id) {
    if (o.timeout) return o.last_expiry || "OFFER_TIMEOUT";
    if (o.retries > 0 && o.dispatch === "SEARCHING")
      return "NO_RIDERS_AVAILABLE";
  }
  if (o.status === "READY" && o.assigned_at && minutes(o.assigned_at) > 10)
    return "PICKUP_DELAY";
  if (o.status === "PICKED_UP" && minutes(o.promised_at) >= 0)
    return "DELIVERY_DELAY";
  return null;
}
const facts = `SELECT o.*,a.name AS restaurant,a.lat AS pickup_lat,a.lng AS pickup_lng,
 l.lat AS rlat,l.lng AS rlng,l.seen_at,(${fresh}) AS live,
 EXISTS(SELECT FROM offers f WHERE f.order_id=o.id AND state='EXPIRED') AS timeout,
 (SELECT kind FROM events e WHERE e.order_id=o.id AND kind IN ('OFFER_TIMEOUT','RIDER_OFFLINE') ORDER BY id DESC LIMIT 1) AS last_expiry
 FROM orders o JOIN actors a ON a.id=o.restaurant_id LEFT JOIN locations l ON l.rider_id=o.rider_id AND o.finished_at IS NULL`;
async function snapshot(u: User, id: string) {
  // A single version of the order, route and event log for each SSE frame.
  return tx(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const o = permitted(u, await one(db, facts + " WHERE o.id=$1", [id]));
    const reason = delayReason(o);
    const rider_location =
      o.rider_id && o.live && !o.finished_at
        ? { lat: o.rlat, lng: o.rlng, seen_at: o.seen_at }
        : null;
    const shop = { lat: o.pickup_lat, lng: o.pickup_lng };
    let eta: number | null = null;
    if (!o.finished_at && o.payment === "PAID") {
      if (rider_location) {
        const trips = await rows(
          db,
          "SELECT o.id,o.lat,o.lng,o.status,a.lat AS plat,a.lng AS plng FROM orders o JOIN actors a ON o.restaurant_id=a.id WHERE o.rider_id=$1 AND o.status IN ('READY','PICKED_UP') ORDER BY o.assigned_at",
          [o.rider_id],
        );
        let from: { lat: number; lng: number } = rider_location,
          length = 0,
          wait = 0;
        for (const t of trips)
          if (t.status === "READY") {
            const p = { lat: t.plat, lng: t.plng };
            length += metres(from, p);
            from = p;
            wait += 2;
          }
        for (const t of trips) {
          length += metres(from, t);
          if (t.id === o.id) break;
          from = t;
          wait++;
        }
        eta = Math.max(1, Math.ceil((length * 1.3) / 330 + wait));
      } else if (o.status === "ACCEPTED" || o.status === "PLACED")
        eta = Math.ceil(
          Math.max(2, 15 - minutes(o.created_at)) +
            (metres(shop, o) * 1.3) / 330 +
            5,
        );
    } else if (o.status === "DELIVERED") eta = 0;
    const { rlat, rlng, live, timeout, space, ...rest } = o;
    return {
      ...rest,
      rider_location,
      rider_online: !!live,
      eta_minutes: eta,
      delay_reason: reason,
      late: !o.finished_at && minutes(o.promised_at) >= 0,
      events: await rows(
        db,
        "SELECT id,kind,at FROM events WHERE order_id=$1 ORDER BY id",
        [id],
      ),
    };
  });
}
@ApiBearerAuth()
@ApiTags("Live tracking and support")
@Controller("api")
export class Tracking {
  @Get("orders/:id") get(@who() u: User, @Param("id") id: string) {
    return snapshot(u, uuid(id));
  }
  @Get("orders/:id/track")
  @ApiProduces("text/event-stream")
  async track(@who() u: User, @Param("id") id: string, @Res() res: Response) {
    const first = await snapshot(u, uuid(id));
    res.set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
      Connection: "keep-alive",
    });
    res.flushHeaders();
    let pending = false,
      busy = false,
      closed = false;
    let sent = "";
    const send = (s: any) => {
      const data = JSON.stringify(s);
      if (data !== sent) {
        res.write("data: " + data + "\n\n");
        sent = data;
      }
    };
    const refresh = async () => {
      if (closed) return;
      if (busy || res.writableNeedDrain) {
        pending = true;
        return;
      }
      busy = true;
      try {
        do {
          pending = false;
          const s = await snapshot(u, id);
          if (!closed) send(s);
        } while (!closed && pending && !res.writableNeedDrain);
      } catch {
        res.end();
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(() => {
      if (!res.writableNeedDrain) res.write(": heartbeat\n\n");
      void refresh();
    }, 15000);
    const stop = () => {
      closed = true;
      clearInterval(timer);
      bus.off(id, refresh);
    };
    res.once("close", stop);
    res.on("drain", () => {
      if (pending) void refresh();
    });
    bus.on(id, refresh);
    send(first);
    // Cover updates committed between the initial authorization read and subscription.
    void refresh();
  }
  @Get("ops") @roles("admin") async ops(@who() u: User) {
    const orders = await rows(
      pool,
      facts + " WHERE o.space=$1 ORDER BY o.created_at DESC LIMIT 500",
      [u.space],
    );
    const positions = await rows(
      pool,
      `SELECT l.rider_id,l.lat,l.lng,l.seen_at,a.name,a.capacity,(SELECT count(*)::int FROM offers f WHERE f.rider_id=l.rider_id AND state IN ('PENDING','ACCEPTED')) AS occupied FROM locations l JOIN actors a ON a.id=l.rider_id WHERE l.space=$1 AND ${fresh}`,
      [u.space],
    );
    const jobs = await one(
      pool,
      `SELECT count(*)::int AS queued,coalesce(sum(failures),0)::int AS failures FROM jobs j JOIN orders o ON o.id=j.order_id WHERE o.space=$1`,
      [u.space],
    );
    return {
      riders: positions,
      ...jobs,
      orders: orders.map((o) => ({ ...o, delay_reason: delayReason(o) })),
    };
  }
  @Post("support/ask")
  @roles("customer", "admin")
  async ask(@who() u: User, @Body() body: unknown) {
    const { order_id, question } = z
      .object({
        order_id: z.uuid(),
        question: z.string().trim().min(1).max(500),
      })
      .parse(body);
    permitted(
      u,
      await one(pool, "SELECT space,customer_id FROM orders WHERE id=$1", [
        order_id,
      ]),
    );
    const decision = await chooseTool(question);
    const tools = {
      get_order: () => snapshot(u, order_id),
      explain_delay: async () => {
        const data = await snapshot(u, order_id);
        const evidence = data.events
          .filter((e: any) =>
            ["OFFER_TIMEOUT", "NO_RIDERS_AVAILABLE", "RIDER_OFFLINE"].includes(
              e.kind,
            ),
          )
          .at(-1);
        return { ...data, evidence: evidence || null };
      },
    };
    if (!decision.tool)
      fail(
        400,
        "UNSUPPORTED_QUESTION",
        "Ask where your order is or why it is late.",
      );
    const data = await tools[decision.tool]();
    const descriptions: Record<string, string> = {
      PLACED:
        data.payment === "PAID"
          ? "Payment is confirmed. The restaurant has yet to accept your order."
          : "The order is waiting for payment.",
      ACCEPTED: "The restaurant is preparing your order.",
      READY: data.rider_id
        ? "Your food is ready and a rider is assigned."
        : data.dispatch === "OFFERED"
          ? "Your food is ready. We are waiting for a rider to accept."
          : "Your food is ready. We are looking for a rider.",
      PICKED_UP: "Your rider has picked up the order and is on the way.",
      DELIVERED: "Your order has been delivered.",
      CANCELLED: "Your order has been cancelled.",
    };
    const why: Record<string, string> = {
      PAYMENT_PENDING:
        "The restaurant can accept it once payment is confirmed.",
      RIDER_OFFLINE: "We have lost the rider’s live location.",
      OFFER_TIMEOUT: "A delivery offer expired before acceptance.",
      NO_RIDERS_AVAILABLE: "Our latest search found no eligible rider nearby.",
      RESTAURANT_DELAY: "The restaurant has exceeded the preparation estimate.",
      PICKUP_DELAY: "Pickup is taking longer than expected.",
      DELIVERY_DELAY:
        "The promised delivery time has passed. The cause is unconfirmed.",
    };
    let answer = descriptions[data.status];
    if (decision.tool === "explain_delay" && !data.finished_at)
      answer +=
        " " +
        (why[data.delay_reason] ||
          (data.late
            ? "The promised time has passed, but the cause is unknown."
            : "The promised delivery time has not passed."));
    if (data.eta_minutes)
      answer += " Estimated arrival in " + data.eta_minutes + " min.";
    return {
      answer,
      order_status: data.status,
      delay_reason: data.delay_reason,
      eta_minutes: data.eta_minutes,
      tools: [decision.tool],
      model: decision.model,
      ...(decision.tool === "explain_delay" ? { evidence: data.evidence } : {}),
    };
  }
}
