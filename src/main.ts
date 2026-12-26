import "reflect-metadata";
import "dotenv/config";
import { Module } from "@nestjs/common";
import { NestFactory, Reflector } from "@nestjs/core";
import { NestExpressApplication } from "@nestjs/platform-express";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { join } from "node:path";
import { Actors } from "./actors";
import { Orders, Payments } from "./orders";
import { Riders } from "./riders";
import { Tracking } from "./tracking";
import { Guard, Errors } from "./auth";
import { migrate, listen } from "./db";
import { startWorkers } from "./dispatch";
import { contracts } from "./openapi";
@Module({ controllers: [Actors, Orders, Payments, Riders, Tracking] })
class App {}
async function main() {
  await migrate();
  await listen();
  const app = await NestFactory.create<NestExpressApplication>(App, {
    rawBody: true,
    logger: ["warn", "error"],
  });
  // The VM publishes only Caddy, which rewrites the forwarding headers.
  if (process.env.TRUST_SINGLE_PROXY === "true") app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.enableShutdownHooks();
  app.useGlobalFilters(new Errors());
  app.useGlobalGuards(new Guard(app.get(Reflector)));
  app.useStaticAssets(join(process.cwd(), "web/dist"));
  const config = new DocumentBuilder()
    .setTitle("Tomato Live")
    .setDescription(
      "All money in integer paise. Use the actor token as a Bearer JWT. The tracking stream sends the order snapshot as JSON in each SSE data frame.",
    )
    .addBearerAuth()
    .setVersion("1.0")
    .build();
  const doc = SwaggerModule.createDocument(app, config);
  contracts(doc);
  SwaggerModule.setup("docs", app, doc);
  await app.listen(
    Number(process.env.PORT || 3100),
    process.env.HOST || "0.0.0.0",
  );
  if (process.env.RUN_WORKER !== "false") startWorkers();
  console.log("Tomato Live listening on", await app.getUrl());
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
