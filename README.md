# Tomato Live

Tomato Live dispatches ready orders to nearby riders and streams the delivery status, position and ETA to the customer. A four-role web app runs the full delivery flow against the same API used by the simulator.

[Architecture](ARCHITECTURE.md) · [API reference](docs/api.md) · [Test results](docs/verification.md) · [CI runs](https://github.com/Ezra-07/india-ai-open-tomatolive/actions/workflows/ci.yml) · [AI usage log](#ai-usage-log)

**Local load test** · 300 orders placed over two minutes, 100 moving riders, 300 deliveries. The 95th percentile from `READY` to the first offer was **275 ms**. The [database audit](docs/verification.md) found zero duplicate assignments, overlapping offers or capacity violations. The last delivery finished at 130 seconds.

![Tomato Live role selector with customer, restaurant, rider and operations views](docs/landing.png)

## Quick start

Requires Docker with Compose v2 and Node.js 22.14 or later. The setup script creates a private `.env` from [`.env.example`](.env.example) with fresh local credentials. It preserves an existing file.

```sh
git clone https://github.com/Ezra-07/india-ai-open-tomatolive.git
cd india-ai-open-tomatolive
node scripts/setup.mjs
docker compose up --build --wait
```

Open the [local app](http://127.0.0.1:3101) or [Swagger UI](http://127.0.0.1:3101/docs). The [OpenAPI document](http://127.0.0.1:3101/docs-json) and [health check](http://127.0.0.1:3101/api/health) are also public on the app host.

Compose starts PostgreSQL 17 with PostGIS, the NestJS API serving the React build and a separate dispatch worker. Startup applies migrations. `docker compose down` stops the stack and retains the database volume. See [configuration and deployment](docs/deployment.md) for ports, development mode and environment variables.

## Test logins and demo

**Select any role to sign in.** The browser obtains fresh demo accounts from `POST /api/demo`. No email, password or external account is needed. Open the four roles in tabs of the **same browser profile** to share one session. A separate private browsing session starts with its own orders.

| Role | Demo account | First action |
| --- | --- | --- |
| [Customer](http://127.0.0.1:3101/#customer) | Aanya | Choose Forno Pizza, add a Margherita and complete the mock checkout. |
| [Restaurant](http://127.0.0.1:3101/#restaurant) | Forno Pizza, Bun Society or The Green Table | Select Forno Pizza and choose **Accept order**. |
| [Rider](http://127.0.0.1:3101/#rider) | Arjun, two slots | Keep **Simulated ride** selected, choose **Go online** and leave the tab open. |
| [Admin](http://127.0.0.1:3101/#admin) | Operations | Inspect the session's orders, riders, queue and delay signals. |

In Restaurant, choose **Mark ready**. In Rider, choose **Accept offer** within 30 seconds, then **Confirm pickup**. Follow the moving rider and ETA in Customer. **Confirm delivery** releases the slot. For a two-order route, accept a second nearby order before completing the first.

Demo tokens expire after 24 hours. **New demo session** resets access in the current browser. The demo uses simulated payments and synthetic Bengaluru locations. Device GPS is optional.

[Menu](docs/cart.png) · [Kitchen](docs/kitchen.png) · [Rider offer](docs/offer.png) · [Live tracking](docs/tracking.png) · [Operations](docs/ops.png) · [Mobile](docs/mobile.png)

## Feature status

| Feature | Status | Behavior |
| --- | --- | --- |
| Authentication and validation | Implemented | Role-scoped JWTs, order ownership checks, validated input and a common error envelope. |
| Orders and payments | Implemented | Customer-scoped idempotency, signed raw-body webhooks, replay protection and guarded transitions. |
| Rider location | Implemented | One indexed position per rider, five-second updates and a 60-second freshness limit. |
| Dispatch | Implemented | Durable queue, nearest eligible rider, 30-second offers and database-enforced slot limits. |
| Tracking | Implemented | Authenticated SSE snapshots with status, position, route-aware ETA and event history. |
| Support and operations | Implemented | `get_order` and `explain_delay` read authorized order data. Operations uses the same delay classification. |
| Race tests and simulator | Implemented | Parallel accepts, cancellation, expiry, worker restart and 100 moving riders. |
| Two-order batching | Implemented | Nearby pickups and destinations can share a rider. The route includes both sets of stops. |
| Surge-aware assignment | Implemented | A shortage of free slots expands search to 10 km immediately and shortens retries. |
| Rate limiting | Implemented | Per-actor or per-IP limits return HTTP 429. Counters are local to one API process. |

## API access

[Request and response examples](docs/api.md) cover the required routes, signature format, cancellation rules and support tools. The service exposes interactive OpenAPI documentation at `/docs`.

For API testing, create all participants in one call. Each call creates an isolated market. Riders become eligible after sending a location.

```sh
curl -fsS http://127.0.0.1:3101/api/eval/actors \
  -H 'Content-Type: application/json' \
  -d '{"riders":2,"restaurants":1,"customers":1,"near":{"lat":12.9716,"lng":77.5946},"rider_capacity":2}'
```

Use the returned role token as `Authorization: Bearer <token>` on protected routes. For Swagger UI, paste only the token into **Authorize**. The demo and evaluation endpoints are enabled by separate environment flags.

## Verification

Run from the repository root with the local Compose stack active. The integration suite manipulates timestamps in the local test database. The browser test uses a fresh Chrome context and accepts a `CHROME_PATH` override.

```sh
npm ci
npm run build
npm run smoke
npm test
npm run test:browser
```

The [verification report](docs/verification.md) includes measured results, raw simulator output and the SQL audit. The simulator's two arguments specify order count and the arrival window in seconds. The recovery test temporarily stops the local worker.

```sh
npm run simulate -- 200 15
npm run simulate -- 300 120
npm run test:capacity
node scripts/recovery.mjs
```

## AI usage log

| Use | Tool and contribution | Verification |
| --- | --- | --- |
| Implementation, 26 Dec 2026 | OpenAI Codex assisted with architecture, backend and frontend code, SQL, tests, CI, deployment configuration and documentation. | [Integration tests](tests/flow.test.mjs), a [four-role browser test](scripts/browser.mjs), a [load simulator](scripts/simulator.mjs) and [database checks](scripts/audit.sql) exercise the resulting implementation. |
| Visual assets, 26 Dec 2026 | OpenAI ImageGen generated the pizza, menu photographs and role illustrations. | [Artwork log](ARTWORK.md) records the prompts and asset names. The [UI captures](docs/verification.md#ui-captures) show the assets in use. |
| Runtime support | When configured, Cloudflare Workers AI selects one of two read-only tools using IBM Granite. A local multinomial Naive Bayes classifier handles offline use and provider failures. | The API renders answers from database results. [Provider tests](tests/support.test.mjs) use simulated tool calls and errors. The recorded end-to-end tests used local inference. |

The local demo needs no external model account. [Provider setup](docs/deployment.md#optional-cloudflare-workers-ai) covers direct API access and live verification. [Support architecture](ARCHITECTURE.md#support-and-delay-classification) explains what the model can access and how the service handles missing evidence.
