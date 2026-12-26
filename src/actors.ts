import { Controller, Post, Body, Get } from "@nestjs/common";
import { ApiTags, ApiBearerAuth } from "@nestjs/swagger";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { User, fail, point, token, open, who } from "./auth";
import { one, pool, rows, tx } from "./db";
const actorSchema = z.object({
  riders: z.int().min(0).max(500),
  restaurants: z.int().min(0).max(100),
  customers: z.int().min(0).max(1000),
  near: point,
  rider_capacity: z.int().min(1).max(10).default(2),
});
const shops = [
  [
    "Forno Pizza",
    "Margherita",
    "Hot honey pepperoni",
    "Pesto burrata",
    "Garlic focaccia",
  ],
  [
    "Bun Society",
    "Classic cheeseburger",
    "Crispy chicken",
    "Veggie stack",
    "Sea salt fries",
  ],
  [
    "The Green Table",
    "Garden harvest bowl",
    "Avocado toast",
    "Pesto spaghetti",
    "Berry yogurt bowl",
  ],
];
async function seed(input: z.infer<typeof actorSchema>, demo: boolean) {
  const space = randomUUID(),
    { near, riders, restaurants, customers, rider_capacity } = input;
  const actors: any[] = [];
  for (const [role, n] of Object.entries({
    customer: customers,
    restaurant: restaurants,
    rider: riders,
    admin: Number(demo),
  })) {
    for (let i = 0; i < n; i++) {
      const shop = shops[i % shops.length];
      const menu =
        role === "restaurant" && demo
          ? shop.slice(1).map((name, j) => ({
              id: i + "-" + j,
              name,
              price: [34900, 39900, 36900, 16900][j],
              image: i * 4 + j,
            }))
          : [];
      const offset = demo
        ? role === "customer"
          ? 0.012
          : role === "restaurant"
            ? i * 0.002
            : -0.006
        : 0;
      actors.push({
        role,
        capacity: role === "rider" ? rider_capacity : 0,
        name:
          role === "restaurant"
            ? shop[0]
            : role === "customer"
              ? "Aanya"
              : role === "rider"
                ? "Arjun"
                : "Operations",
        menu,
        lat: Math.min(90, Math.max(-90, near.lat + offset)),
        lng: Math.min(180, Math.max(-180, near.lng + offset * 0.7)),
      });
    }
  }
  return tx(async (db) => {
    const people = await rows(
      db,
      `INSERT INTO actors(space,role,name,capacity,lat,lng,menu,demo)
 SELECT $1,x.role,x.name,x.capacity,x.lat,x.lng,x.menu,$3 FROM jsonb_to_recordset($2::jsonb)
 AS x(role text,name text,capacity int,lat float8,lng float8,menu jsonb) RETURNING *`,
      [space, JSON.stringify(actors), demo],
    );
    await db.query(
      "INSERT INTO slots SELECT id,generate_series(1,capacity) FROM actors WHERE space=$1 AND role='rider'",
      [space],
    );
    const project = (role: string) =>
      people
        .filter((a) => a.role === role)
        .map((a) => ({
          id: a.id,
          token: token(a),
          ...(role === "rider" ? { capacity: a.capacity } : {}),
          ...(demo
            ? { name: a.name, lat: a.lat, lng: a.lng, menu: a.menu }
            : {}),
        }));
    return {
      riders: project("rider"),
      restaurants: project("restaurant"),
      customers: project("customer"),
      ...(demo ? { admins: project("admin") } : {}),
    };
  });
}
@ApiTags("Access")
@Controller("api")
export class Actors {
  @Get("health") @open() async health() {
    await one(pool, "SELECT 1");
    return { status: "ok", demo: process.env.ENABLE_DEMO === "true" };
  }
  @Post("eval/actors") @open() async evalActors(@Body() body: unknown) {
    if (process.env.ENABLE_EVAL !== "true")
      fail(404, "DISABLED", "Evaluation is disabled.");
    return seed(actorSchema.parse(body), false);
  }
  @Post("demo") @open() demo() {
    if (process.env.ENABLE_DEMO !== "true")
      fail(404, "DISABLED", "Demo sessions are disabled.");
    return seed(
      {
        riders: 1,
        customers: 1,
        restaurants: 3,
        rider_capacity: 2,
        near: { lat: 12.9716, lng: 77.5946 },
      },
      true,
    );
  }
  @Get("me") @ApiBearerAuth() async me(@who() u: User) {
    return one(
      pool,
      "SELECT id,name,role,capacity,lat,lng FROM actors WHERE id=$1",
      [u.id],
    );
  }
}
