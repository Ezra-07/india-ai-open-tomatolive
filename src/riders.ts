import { Controller, Get, Post, Body, Param } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { z } from "zod";
import { pool, rows, tx, one, fresh } from "./db";
import { roles, who, User, uuid, fail, point } from "./auth";
import { acceptOffer } from "./dispatch";
function own(u: User, id: string) {
  if (uuid(id) !== u.id) fail(403, "FORBIDDEN", "Use your own rider ID.");
}
@ApiBearerAuth()
@ApiTags("Riders")
@Controller("api/riders/:id")
export class Riders {
  @Post("location")
  @roles("rider")
  async location(
    @who() u: User,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    own(u, id);
    const p = point
      .extend({
        timestamp: z
          .union([
            z.iso.datetime({ offset: true }),
            z.number().positive().max(1e13),
          ])
          .optional(),
        online: z.boolean().default(true),
      })
      .parse(body);
    const t =
      typeof p.timestamp === "number" && p.timestamp < 1e11
        ? p.timestamp * 1000
        : p.timestamp;
    const at = t != null ? new Date(t) : new Date();
    if (
      !Number.isFinite(at.getTime()) ||
      at.getTime() > Date.now() + 5000 ||
      at.getTime() <= Date.now() - 60000
    )
      fail(400, "STALE_PING", "Send a current location.");
    return tx(async (db) => {
      const row = await one(
        db,
        `INSERT INTO locations (rider_id,space,lat,lng,sample_at,seen_at,online)
 VALUES ($1,$2,$3,$4,$5,least($5,clock_timestamp()),$6)
 ON CONFLICT (rider_id) DO UPDATE SET lat=excluded.lat,lng=excluded.lng,seen_at=excluded.seen_at,sample_at=excluded.sample_at,online=excluded.online
 WHERE locations.sample_at<=excluded.sample_at RETURNING rider_id,lat,lng,seen_at,online`,
        [id, u.space, p.lat, p.lng, at, p.online],
      );
      if (!row)
        fail(409, "STALE_PING", "A newer position was already received.");
      if (!p.online)
        await db.query(
          "UPDATE jobs SET due=clock_timestamp() WHERE order_id IN (SELECT order_id FROM offers WHERE rider_id=$1 AND state='PENDING')",
          [id],
        );
      await db.query(
        "SELECT pg_notify('tomatoes',id::text) FROM orders WHERE rider_id=$1 AND status IN ('READY','PICKED_UP')",
        [id],
      );
      return row;
    });
  }
  @Get("offers")
  @roles("rider")
  async offers(@who() u: User, @Param("id") id: string) {
    own(u, id);
    return {
      offers: await rows(
        pool,
        `SELECT f.id AS offer_id,f.order_id,f.expires_at,a.name AS restaurant,a.lat AS pickup_lat,a.lng AS pickup_lng,o.lat,o.lng
 FROM offers f JOIN orders o ON o.id=f.order_id JOIN actors a ON a.id=o.restaurant_id JOIN locations l ON l.rider_id=f.rider_id
 WHERE f.rider_id=$1 AND f.state='PENDING' AND f.expires_at>clock_timestamp() AND ${fresh} ORDER BY f.created_at`,
        [id],
      ),
    };
  }
  @Post("offers/:offerId/accept")
  @roles("rider")
  accept(
    @who() u: User,
    @Param("id") id: string,
    @Param("offerId") offer: string,
  ) {
    own(u, id);
    return acceptOffer(id, uuid(offer));
  }
}
