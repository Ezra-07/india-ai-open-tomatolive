# Tomato Live

Tomato Live is a food delivery dispatch and tracking system. When a restaurant marks an order ready, Tomato Live offers it to the nearest available rider with room to carry it. Customers can follow the rider on a live map and see the estimated arrival time update as the delivery progresses.

[Quick start](#quick-start) · [Architecture](ARCHITECTURE.md) · [API reference](docs/api.md) · [Benchmarks](docs/verification.md) · [CI runs](https://github.com/Ezra-07/india-ai-open-tomatolive/actions/workflows/ci.yml)

![Tomato Live role selector with customer, restaurant, rider and operations views](docs/landing.png)

## How dispatch works

1. **Queue the order.** A restaurant marks a paid order `READY`. The NestJS API writes the new status and a dispatch job in one PostgreSQL transaction. A separate worker picks up the job.
2. **Reserve a slot.** PostGIS ranks eligible riders by distance to the restaurant. The worker locks a candidate, rechecks availability and reserves a slot for 30 seconds. Two unique indexes prevent overlapping offers for an order and double booking of a rider's slot.
3. **Accept or retry.** Acceptance converts the reservation into an assignment. The database checks the deadline even when the worker is delayed. A late acceptance returns HTTP 409 and the worker retries with another rider.
4. **Track the delivery.** The rider sends a position every five seconds. Server-sent events update the customer's map, order status and ETA. A rider who goes silent for 60 seconds becomes ineligible for new offers.

The [simulator](docs/verification.md#dispatch-benchmark) placed 300 orders over two minutes. With 100 moving riders, all 300 orders reached delivery in 132 seconds from the start of the run. The 95th percentile from `READY` to first offer was **261 ms**. The [database audit](scripts/audit.sql) found **zero** duplicate assignments, overlapping offers or capacity violations.

## Quick start

Install Docker with Compose v2 or later and Node.js 22.14 or later. No cloud account or API key is needed.

```sh
git clone https://github.com/Ezra-07/india-ai-open-tomatolive.git
cd india-ai-open-tomatolive
node scripts/setup.mjs
docker compose up --build --wait
```

**[Open the local app](http://127.0.0.1:3101/)** · [Swagger UI](http://127.0.0.1:3101/docs) · [OpenAPI JSON](http://127.0.0.1:3101/docs-json) · [Health check](http://127.0.0.1:3101/api/health)

The setup script creates a private `.env` from [`.env.example`](.env.example) with fresh credentials and preserves any existing file. Compose starts PostgreSQL 17 with PostGIS, the API serving the React build and a separate dispatch worker. Migrations run on startup. Use `docker compose down` to stop the stack and keep its database volume.

## Try a delivery

Open the roles in separate tabs of the **same browser profile** so they share one demo market. Selecting a role creates or reuses a session with mock payments and simulated locations in Bengaluru. No password is needed.

| Role | Action |
| --- | --- |
| [Customer](http://127.0.0.1:3101/#customer) | As Aanya, order a Margherita from Forno Pizza and finish checkout. |
| [Restaurant](http://127.0.0.1:3101/#restaurant) | Select Forno Pizza and choose **Accept order**. |
| [Rider](http://127.0.0.1:3101/#rider) | As Arjun, keep **Simulated ride** selected and choose **Go online**. Leave this tab open. |
| [Restaurant](http://127.0.0.1:3101/#restaurant) | Choose **Mark ready** to trigger dispatch. |
| [Rider](http://127.0.0.1:3101/#rider) | Choose **Accept offer** within 30 seconds, then **Confirm pickup**. Follow the trip in Customer before choosing **Confirm delivery**. |
| [Admin](http://127.0.0.1:3101/#admin) | Inspect the order timeline, rider availability, queue and delay signals. |

![Customer tracking a delivery on the map with the rider's position and estimated arrival](docs/tracking.png)

[Menu](docs/cart.png) · [Kitchen](docs/kitchen.png) · [Rider offer](docs/offer.png) · [Operations](docs/ops.png) · [Mobile](docs/mobile.png)

## Design choices

- **Batching and surge.** A second order can share a rider when pickup and delivery stops are close enough. When at least three orders are searching and they outnumber free slots, the search expands immediately to 10 km.
- **Order integrity.** Customer-scoped idempotency keys protect retries. The API verifies signed mock payment webhooks, rejects replays and blocks restaurant acceptance until payment succeeds.
- **Access and rate limits.** Role-scoped JWTs and ownership checks isolate markets. Each API process limits requests by actor or IP and returns HTTP 429 when the limit is reached.
- **Order support.** A local classifier selects `get_order` or `explain_delay`. Both read the authorized order from PostgreSQL. [Cloudflare Workers AI](docs/deployment.md#optional-cloudflare-workers-ai) can optionally select the tool. The server supplies all order facts.

See the [architecture and trade-offs](ARCHITECTURE.md) for the schema, concurrency controls, recovery behavior and ETA formula.

## Explore the API

Create a test market with one customer, one restaurant and two riders. Use participants from the same response for each scenario. A rider enters the dispatch pool after the first online location update.

```sh
curl -fsS http://127.0.0.1:3101/api/eval/actors \
  -H 'Content-Type: application/json' \
  -d '{"riders":2,"restaurants":1,"customers":1,"near":{"lat":12.9716,"lng":77.5946},"rider_capacity":2}'
```

Use a returned token as `Authorization: Bearer <token>` or paste the token into **Authorize** in Swagger UI. The [API guide](docs/api.md) includes request examples, webhook signing, cancellation rules and streaming. See [configuration and deployment](docs/deployment.md) for development mode and the flags that control test accounts.

## Run the tests

From the repository root, keep the local Compose stack running. Use a disposable database for the integration suite, which changes test timestamps. The browser test requires Chrome or Chromium and accepts a `CHROME_PATH` override.

```sh
npm ci
npm run build
npm run smoke
node scripts/support-check.mjs
node scripts/dispatch-check.mjs
npm test
npm run test:browser
```

The [dispatch check](scripts/dispatch-check.mjs) exercises batching, surge, rate limiting and a real 30-second expiry. The [simulator](scripts/simulator.mjs) accepts an order count and an arrival window in seconds. The recovery test temporarily stops the local worker.

```sh
npm run simulate -- 200 15
npm run simulate -- 300 120
npm run test:capacity
node scripts/recovery.mjs
```

The [verification report](docs/verification.md) includes raw results, test conditions and the SQL audit.
