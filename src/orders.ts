import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  Headers,
  RawBodyRequest,
  Req,
  HttpCode,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags, ApiHeader } from "@nestjs/swagger";
import { Request } from "express";
import { z } from "zod";
import { createHmac, timingSafeEqual, randomUUID } from "node:crypto";
import { roles, who, User, fail, uuid, point, open } from "./auth";
import { one, pool, rows, tx, event } from "./db";
import { release } from "./dispatch";
const amount = z.int().min(1).max(100000000);
const create = z.object({
  restaurant_id: z.uuid(),
  delivery_location: point.optional(),
  delivery_lat: point.shape.lat.optional(),
  delivery_lng: point.shape.lng.optional(),
  address: z.string().trim().max(250).optional(),
  total: amount.optional(),
  items: z
    .array(
      z.object({
        id: z.string().max(100).optional(),
        name: z.string().max(120).optional(),
        quantity: z.int().positive().max(100).default(1),
        unit_price: amount.optional(),
        price: amount.optional(),
        note: z.string().max(200).optional(),
      }),
    )
    .min(1)
    .max(50)
    .optional(),
});
export function permitted(u: User, o: any) {
  if (!o || o.space !== u.space) fail(404, "NOT_FOUND", "Order not found.");
  if (u.role !== "admin" && o[u.role + "_id"] !== u.id)
    fail(403, "FORBIDDEN", "This order belongs to another account.");
  return o;
}
const next: Record<string, string> = {
  PLACED: "ACCEPTED",
  ACCEPTED: "READY",
  READY: "PICKED_UP",
  PICKED_UP: "DELIVERED",
};
@ApiTags("Orders")
@ApiBearerAuth()
@Controller("api/orders")
export class Orders {
  @Post()
  @roles("customer")
  @ApiHeader({ name: "Idempotency-Key", required: true })
  async place(
    @who() u: User,
    @Headers("idempotency-key") key: string,
    @Body() body: unknown,
  ) {
    z.string().trim().min(1).max(180).parse(key);
    const input = create.parse(body);
    return tx(async (db) => {
      const reserved = await one(
        db,
        "INSERT INTO requests(customer_id,key,body) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING key",
        [u.id, key, body],
      );
      if (!reserved) {
        const prev = await one(
          db,
          "SELECT result,body=$3::jsonb AS same FROM requests WHERE customer_id=$1 AND key=$2",
          [u.id, key, body],
        );
        if (!prev.same)
          fail(
            409,
            "IDEMPOTENCY_CONFLICT",
            "Key was used for different input.",
          );
        return prev.result;
      }
      const shop = await one(
        db,
        "SELECT * FROM actors WHERE id=$1 AND space=$2 AND role='restaurant'",
        [input.restaurant_id, u.space],
      );
      if (!shop) fail(404, "NOT_FOUND", "Restaurant not found.");
      const customer = await one(db, "SELECT lat,lng FROM actors WHERE id=$1", [
        u.id,
      ]);
      const dest =
        input.delivery_location ??
        (input.delivery_lat != null || input.delivery_lng != null
          ? point.parse({ lat: input.delivery_lat, lng: input.delivery_lng })
          : customer);
      const items = (input.items || []).map((item) => {
        const menu = shop.menu.find((m: any) => m.id === item.id);
        if (shop.demo && !menu)
          fail(400, "UNKNOWN_ITEM", "Choose items from this restaurant.");
        const price = menu?.price ?? item.unit_price ?? item.price;
        return {
          id: item.id,
          name: menu?.name || item.name || "Meal",
          unit_price: price,
          quantity: item.quantity,
          note: item.note,
        };
      });
      const computed =
        items.length && items.every((i) => i.unit_price)
          ? items.reduce((s, i) => s + i.quantity * i.unit_price, 0)
          : undefined;
      const total = amount.parse(
        computed ?? (!shop.demo ? input.total : undefined),
      );
      if (input.total && input.total !== total)
        fail(400, "TOTAL_MISMATCH", "Line items do not match total.");
      const order = await one(
        db,
        `INSERT INTO orders(space,customer_id,restaurant_id,total,items,lat,lng,address)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [
          u.space,
          u.id,
          shop.id,
          total,
          JSON.stringify(items),
          dest.lat,
          dest.lng,
          input.address || "Delivery pin",
        ],
      );
      await event(db, order.id, "PLACED");
      await db.query(
        "UPDATE requests SET result=$3 WHERE customer_id=$1 AND key=$2",
        [u.id, key, order],
      );
      return order;
    });
  }
  @Get()
  async list(@who() u: User) {
    const filter = u.role === "admin" ? "o.space" : "o." + u.role + "_id";
    return {
      orders: await rows(
        pool,
        `SELECT o.*,a.name AS restaurant,a.lat AS pickup_lat,a.lng AS pickup_lng FROM orders o JOIN actors a ON a.id=o.restaurant_id WHERE ${filter}=$1 ORDER BY (o.finished_at IS NULL) DESC,o.created_at DESC LIMIT 500`,
        [u.role === "admin" ? u.space : u.id],
      ),
    };
  }
  @Post(":id/status")
  @HttpCode(200)
  async status(@who() u: User, @Param("id") id: string, @Body() body: unknown) {
    const { status, reason } = z
      .object({
        status: z.enum([
          "PLACED",
          "ACCEPTED",
          "READY",
          "PICKED_UP",
          "DELIVERED",
          "CANCELLED",
        ]),
        reason: z.string().trim().max(240).optional(),
      })
      .parse(body);
    return tx(async (db) => {
      const o = permitted(
        u,
        await one(db, "SELECT * FROM orders WHERE id=$1 FOR UPDATE", [
          uuid(id),
        ]),
      );
      const cancelled = status === "CANCELLED",
        terminal = cancelled || status === "DELIVERED";
      if (cancelled) {
        if (u.role === "rider") fail(403, "FORBIDDEN", "Riders cannot cancel.");
        if (
          ![
            "PLACED",
            "ACCEPTED",
            ...(u.role !== "customer" ? ["READY"] : []),
          ].includes(o.status)
        )
          fail(
            409,
            "ILLEGAL_TRANSITION",
            "The cancellation window has closed.",
          );
      } else {
        if (next[o.status] !== status)
          fail(
            409,
            "ILLEGAL_TRANSITION",
            "Cannot move from " + o.status + " to " + status + ".",
          );
        if (
          (["ACCEPTED", "READY"].includes(status) ? "restaurant" : "rider") !==
          u.role
        )
          fail(403, "FORBIDDEN", "Wrong role for this change.");
        if (o.payment !== "PAID")
          fail(409, "PAYMENT_REQUIRED", "Wait for payment confirmation.");
      }
      if (terminal) await release(db, id, cancelled ? "CANCELLED" : "DONE");
      const result = await one(
        db,
        `UPDATE orders SET status=$2,reason=$3,
 ready_at=CASE WHEN $2='READY' THEN clock_timestamp() ELSE ready_at END,
 picked_at=CASE WHEN $2='PICKED_UP' THEN clock_timestamp() ELSE picked_at END,
 finished_at=CASE WHEN $4 THEN clock_timestamp() ELSE finished_at END,
 dispatch=CASE WHEN $2='READY' THEN 'SEARCHING' WHEN $4 THEN 'CLOSED' ELSE dispatch END,
 payment=CASE WHEN $2='CANCELLED' AND payment='PAID' THEN 'REFUND_PENDING' ELSE payment END
 WHERE id=$1 RETURNING *`,
        [
          id,
          status,
          cancelled ? reason || "Cancelled by " + u.role : null,
          terminal,
        ],
      );
      if (status === "READY")
        await db.query("INSERT INTO jobs(order_id) VALUES ($1)", [id]);
      await event(db, id, status);
      return result;
    });
  }
}
function signature(t: string, raw: Buffer) {
  const secret = process.env.WEBHOOK_SECRET;
  if (!secret) fail(503, "PAYMENTS_DISABLED", "Payment secret is missing.");
  return createHmac("sha256", secret)
    .update(t + ".")
    .update(raw)
    .digest();
}
const webhook = z.object({
  id: z.string().min(1).max(160),
  type: z.literal("payment.succeeded"),
  data: z.object({ order_id: z.uuid(), amount }),
});
async function processPayment(header: string, raw: Buffer) {
  const parts = /^t=(\d{10}),\s*v1=([0-9a-fA-F]{64})$/.exec(header || "");
  if (
    !parts ||
    !raw ||
    Math.abs(Date.now() / 1000 - Number(parts[1])) > 300 ||
    !timingSafeEqual(signature(parts[1], raw), Buffer.from(parts[2], "hex"))
  )
    fail(401, "BAD_SIGNATURE", "Invalid or stale payment signature.");
  const message = webhook.parse(JSON.parse(raw.toString("utf8")));
  return tx(async (db) => {
    const order = await one(db, "SELECT * FROM orders WHERE id=$1 FOR UPDATE", [
      message.data.order_id,
    ]);
    if (!order) fail(404, "NOT_FOUND", "Order not found.");
    if (order.total !== message.data.amount)
      fail(409, "AMOUNT_MISMATCH", "Payment amount does not match the order.");
    const recorded = await one(
      db,
      "INSERT INTO payments(event_id,order_id,amount) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING event_id",
      [message.id, order.id, order.total],
    );
    if (!recorded)
      fail(409, "PAYMENT_REPLAY", "Payment has already been processed.");
    const payment = order.status === "CANCELLED" ? "REFUND_PENDING" : "PAID";
    await db.query("UPDATE orders SET payment=$1 WHERE id=$2", [
      payment,
      order.id,
    ]);
    await event(db, order.id, payment);
    return { order_id: order.id, payment };
  });
}
@ApiTags("Payments")
@Controller("api/payments")
export class Payments {
  @Post("webhook")
  @open()
  @HttpCode(200)
  @ApiHeader({ name: "X-Signature", required: true })
  webhook(
    @Headers("x-signature") h: string,
    @Req() req: RawBodyRequest<Request>,
  ) {
    return processPayment(h, req.rawBody!);
  }
  @Post("demo/:id")
  @roles("customer")
  @ApiBearerAuth()
  async demo(@who() u: User, @Param("id") id: string) {
    if (!u.demo || process.env.ENABLE_DEMO !== "true")
      fail(404, "DISABLED", "No demo checkout available.");
    const o = permitted(
      u,
      await one(pool, "SELECT * FROM orders WHERE id=$1", [uuid(id)]),
    );
    const raw = Buffer.from(
      JSON.stringify({
        id: randomUUID(),
        type: "payment.succeeded",
        data: { order_id: id, amount: o.total },
      }),
    );
    const t = String(Math.floor(Date.now() / 1000));
    return processPayment(
      "t=" + t + ",v1=" + signature(t, raw).toString("hex"),
      raw,
    );
  }
}
