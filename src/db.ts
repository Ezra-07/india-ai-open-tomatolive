import "dotenv/config";
import { Pool, PoolClient } from "pg";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 24,
  connectionTimeoutMillis: 8000,
});
pool.on("error", (e) => console.error("Postgres connection", e.message));
export type DB = PoolClient | Pool;
export const rows = async (db: DB, s: string, args: unknown[] = []) =>
  (await db.query(s, args)).rows;
export const one = async (db: DB, s: string, args: unknown[] = []) =>
  (await rows(db, s, args))[0];
export async function tx<T>(fn: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const value = await fn(db);
    await db.query("COMMIT");
    return value;
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}
export let gis = false;
export async function migrate() {
  await tx(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(5622198)");
    await db.query(
      "CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY, value text)",
    );
    const prev = await one(db, "SELECT value FROM migrations WHERE name='001'");
    if (prev) {
      gis = prev.value === "gis";
      return;
    }
    gis = !!(await one(
      db,
      "SELECT 1 FROM pg_available_extensions WHERE name='postgis'",
    ));
    await db.query(readFileSync("sql/001.sql", "utf8"));
    await db.query(
      gis
        ? `CREATE EXTENSION IF NOT EXISTS postgis;
 ALTER TABLE locations ADD COLUMN point geography(Point,4326) GENERATED ALWAYS AS
 (ST_SetSRID(ST_MakePoint(lng,lat),4326)::geography) STORED;
 CREATE INDEX nearby ON locations USING gist(point)`
        : `CREATE EXTENSION IF NOT EXISTS cube; CREATE EXTENSION IF NOT EXISTS earthdistance;
 CREATE INDEX nearby ON locations USING gist(ll_to_earth(lat,lng))`,
    );
    await db.query("INSERT INTO migrations VALUES ('001',$1)", [
      gis ? "gis" : "earth",
    ]);
  });
  console.log("Location index:", gis ? "PostGIS" : "earthdistance");
}
export const bus = new EventEmitter().setMaxListeners(0);
export async function listen() {
  const db = await pool.connect();
  let down = false;
  const retry = () => {
    if (!down) {
      down = true;
      db.release(true);
      setTimeout(
        () => listen().catch(() => setTimeout(retryListen, 2000)),
        1000,
      );
    }
  };
  db.on("error", retry);
  db.on("end", retry);
  db.on("notification", (e) => bus.emit(e.payload!));
  await db.query("LISTEN tomatoes");
}
function retryListen() {
  listen().catch(() => setTimeout(retryListen, 2000));
}
export async function event(db: DB, id: string, kind: string) {
  await db.query("INSERT INTO events(order_id,kind) VALUES ($1,$2)", [
    id,
    kind,
  ]);
  await db.query("SELECT pg_notify('tomatoes',$1)", [id]);
}
export const fresh =
  "l.online AND l.seen_at > clock_timestamp()-interval '60 seconds'";
export const busy = "state IN ('PENDING','ACCEPTED')";
export const asNumber = (x: string | undefined, fallback: number) =>
  Number(x) || fallback;
export function metres(a: any, b: any) {
  const r = Math.PI / 180;
  const h =
    Math.sin(((a.lat - b.lat) * r) / 2) ** 2 +
    Math.cos(a.lat * r) *
      Math.cos(b.lat * r) *
      Math.sin(((a.lng - b.lng) * r) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
}
