import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const target = new URL("../.env", import.meta.url);
const sample = new URL("../.env.example", import.meta.url);
const random = () => randomBytes(32).toString("hex");

if (existsSync(target)) {
  console.log("Keeping existing .env. See docs/deployment.md for updates.");
} else {
  const password = random();
  const config = readFileSync(sample, "utf8")
    .replace(/^POSTGRES_PASSWORD=$/m, "POSTGRES_PASSWORD=" + password)
    .replace("LOCAL_DB_PASSWORD", password)
    .replace(/^JWT_SECRET=$/m, "JWT_SECRET=" + random())
    .replace(/^WEBHOOK_SECRET=$/m, "WEBHOOK_SECRET=" + random());
  writeFileSync(target, config, { mode: 0o600, flag: "wx" });
  console.log("Created .env with local database, JWT and webhook credentials.");
}
