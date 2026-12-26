# Tomato Live

Order lunch in one tab, prepare it in a second and deliver it in a third. The same NestJS API powers all four views and the automated test hooks. PostgreSQL stores the order lifecycle, an asynchronous job queue, rider slots and the latest indexed GPS position. The React app listens to authenticated server-sent events.

![Role chooser](docs/landing.png)

## Run locally

Requires Docker with Compose v2 or later. Node 24 is useful for running the tests from the host. Run from the repository root. Generate a fresh local configuration once, keeping any existing private configuration.

```sh
if [ ! -f .env ]; then
  umask 077
  sed "s/replace-with-random-32-byte-secret/$(openssl rand -hex 48)/" .env.example > .env
fi
docker compose up --build --wait
docker compose ps
```

- [Web app](http://127.0.0.1:3101) · [Swagger UI](http://127.0.0.1:3101/docs) · [OpenAPI JSON](http://127.0.0.1:3101/docs-json) · [Health](http://127.0.0.1:3101/api/health)
- Compose runs the API and worker in separate containers from one image. The development database listens on loopback port 55432. A named volume retains data across restarts. Stop the stack using `docker compose down`.
- For source development run `docker compose up -d --wait db`, `npm ci`, `npm run dev` and in another terminal `npm run web`. The Vite server on port 5173 proxies to the standalone backend on 3100. Use `BASE_URL=http://127.0.0.1:3100 npm test` for this layout. A production build uses `npm run build` and `npm start`.
- Migration runs under a PostgreSQL advisory lock on startup. The database user needs extension creation privileges or preinstalled extensions. PostGIS is preferred. If unavailable, fresh databases use the indexed cube and earthdistance extensions. The chosen backend is recorded in migrations.

## Walkthrough

1. Open [Customer](http://127.0.0.1:3101/#customer). Choose Forno Pizza, add a Margherita and check out. Adjust the delivery pin if desired. The mock checkout runs through the same raw-body signature verifier and payment transaction as the provider webhook. No real payment occurs.
2. Open [Restaurant](http://127.0.0.1:3101/#restaurant) in another tab in the same browser. Choose the same kitchen and accept its paid ticket.
3. Open [Rider](http://127.0.0.1:3101/#rider). Select simulated movement and go online. Keep this tab open. Device GPS is also available where the browser allows it. Real GPS outside the 10 km pickup radius will not match the Bengaluru demo.
4. Mark the ticket ready in Restaurant. Accept it in Rider within 30 seconds, then confirm pickup. Observe the position and ETA in Customer. Ask both support questions. After confirming delivery, check the slot count.
5. Open [Admin](http://127.0.0.1:3101/#admin) to inspect the fleet, jobs, delay signals and event timeline. To demonstrate batching, place a second nearby order before delivering the first. To see a delay, mark an order ready with no riders online.
6. Each browser session has a separate set of actors. The launcher stores its scoped demo tokens in local storage so tabs can cooperate. New demo session resets this browser's view. Tokens expire after 24 hours. The demo admin has access only to its own session. Use the evaluation endpoint for load tests.

## API contract

Use JSON and `Authorization: Bearer <token>` for role-protected routes. Currency is integer paise. IDs are UUIDs, timestamps are UTC ISO strings, and coordinates use decimal degrees. Errors have a single shape, for example `{"error":{"code":"OFFER_EXPIRED","message":"The 30-second offer window has ended."}}`. Invalid input is 400, bad credentials or signatures 401, wrong role 403, missing or cross-session resources 404, conflicts 409 and throttling 429.

### Actors and orders

```http
POST /api/eval/actors
Content-Type: application/json

{"riders":2,"restaurants":1,"customers":1,"near":{"lat":12.9716,"lng":77.5946},"rider_capacity":2}
```

Enable with `ENABLE_EVAL=true`. The response contains `riders` with id, token, capacity and `restaurants` and `customers` with id and token. A call creates one isolated test market. Use all actors for a scenario from the same call. Restaurant and default customer coordinates are set to near. Riders enter the search after a ping. `POST /api/demo` separately provisions the four UI roles and menus when `ENABLE_DEMO=true`.

```http
POST /api/orders
Authorization: Bearer <customer token>
Idempotency-Key: lunch-001
Content-Type: application/json

{"restaurant_id":"<restaurant UUID>","total":34900,"delivery_location":{"lat":12.985,"lng":77.601}}
```

Evaluation actors can send an explicit total or priced lines such as `"items":[{"name":"Margherita","unit_price":34900,"quantity":1}]`. The demo UI must supply menu item IDs. Server prices override any demo client price. A contradictory total is rejected. Delivery coordinates default to the seeded customer's position. The response includes id, status and total. The unique customer/key pair and JSON payload live in the same transaction as the order. Identical retries return the original creation response. A changed payload reusing the key returns 409.

### Payment and legal transitions

`POST /api/payments/webhook` takes the exact body bytes with a signature. Use the evaluation-only secret `whsec_aiopen_r2_test` in the evaluation environment. Example in Node.js:

```js
import { createHmac, randomUUID } from 'node:crypto'
const raw = JSON.stringify({
  id: randomUUID(), type: 'payment.succeeded',
  data: { order_id: order.id, amount: order.total }
})
const t = Math.floor(Date.now()/1000)
const digest = createHmac('sha256', process.env.WEBHOOK_SECRET)
  .update(t + '.' + raw).digest('hex')
await fetch(base + '/api/payments/webhook', {
  method: 'POST', body: raw,
  headers: { 'Content-Type': 'application/json', 'X-Signature': 't='+t+',v1='+digest }
})
```

The verifier uses a constant-time comparison and a five-minute tolerance. An event ID and a successful payment per order are independently unique. The order is locked before amount checking and event insertion. Duplicates return 409 without another effect. A late payment for a cancelled order records REFUND_PENDING. The mock does not transfer funds.

`POST /api/orders/:id/status` takes `{"status":"ACCEPTED"}`. The optional cancellation reason is a string. Payment and dispatch have their own fields.

| From | To | Who and when |
|---|---|---|
| PLACED | ACCEPTED | Owning restaurant after payment succeeds |
| ACCEPTED | READY | Owning restaurant. Commits the dispatch job in the same transaction |
| READY | PICKED_UP | Assigned rider only |
| PICKED_UP | DELIVERED | Assigned rider. Releases the slot |
| PLACED, ACCEPTED | CANCELLED | Owning customer, restaurant or scoped admin |
| READY | CANCELLED | Owning restaurant or scoped admin |

DELIVERED and CANCELLED are terminal. Cancellation closes current reservations and jobs atomically. `GET /api/orders/:id` returns the authorized snapshot. `GET /api/orders` lists the caller's orders, with active orders first. `GET /api/me` returns the authenticated profile.

### Dispatch, tracking and support

| Route | Input or result |
|---|---|
| POST /api/riders/:id/location | Rider sends `{"lat":12.9716,"lng":77.5946}` every five seconds. Optional timestamp in ISO, epoch seconds or milliseconds. Set online to false to explicitly go offline. |
| GET /api/riders/:id/offers | `{"offers":[{"offer_id":"…","order_id":"…","expires_at":"…"}]}` with pickup and delivery coordinates |
| POST /api/riders/:id/offers/:offerId/accept | Matching rider, empty JSON object. Expired offers return 409. |
| GET /api/orders/:id/track | Authenticated SSE. Each data frame is an entire order snapshot including status, rider_location and eta_minutes. |
| POST /api/support/ask | Customer or scoped admin sends `{"order_id":"…","question":"Why is it late?"}`. Result includes answer, order_status, eta_minutes, delay_reason, model and tools. |
| GET /api/ops | Scoped admin sees queue counts, fleet positions, occupied slots and delay signals. |

```sh
curl -N -H "Authorization: Bearer $CUSTOMER_TOKEN" "$BASE_URL/api/orders/$ORDER_ID/track"
```

Browser clients use streaming fetch to send a bearer header. Reconnect to receive an immediate current snapshot. Each frame is read in a short repeatable-read transaction. PostgreSQL notifications fan changes out after commit. A 15-second heartbeat and snapshot refresh cover signal loss or missed notifications. The database keeps lifecycle history and only the latest position, so reconnect restores current state without replaying every GPS ping.

## Walkthrough questions

**How can multiple workers be safe?** PostgreSQL is authoritative. The READY transaction writes one durable job keyed by order ID. Workers claim due work with `FOR UPDATE OF o SKIP LOCKED`. The request handler never selects riders. The transaction locks the order first and serializes reservations on each candidate rider. Every slot is a database row. A composite foreign key enforces existence. Unique partial indexes on active order ID and active rider/slot prevent duplicate assignments and oversubscription even with competing workers. PENDING and ACCEPTED occupy the same slot. Acceptance changes the state in place. Rollback leaves the job available after a crash.

**What happens at the deadline?** A pending offer is valid only while its database expiry is in the future. The acceptance update checks `clock_timestamp()` after acquiring locks. A delayed worker cannot extend the deadline. A due job closes the old offer and skips that rider for 45 seconds while it tries the next eligible candidate. A successful duplicate acceptance by the same rider returns the existing assignment while active. A rider who goes silent after acceptance is flagged. The order is not handed to a second rider.

**How do writes scale?** One upsert per rider prevents an unbounded ping log. The PostGIS GiST geography index restricts candidates to the pickup radius, then exact distance and rider ID determine order. Older sample times cannot replace newer ones. Queries always filter on a 60-second freshness window. New pings fan out only to active orders for that rider. The small evaluation profile is 20 location writes per second. Higher scale would require measurements of index churn, connections, notification fan-out and hot pickup areas.

**What do the bonuses do?** Close pickups within 1.8 km and drops within 3.5 km can share slots. After pickup, a new pickup must be within 1 km of the rider. The suggested route visits outstanding pickups then deliveries in assignment order. When waiting orders exceed free slots and there are more than two waiting orders, the worker searches 10 km immediately and retries every second. Normal search starts at 3 km, then 6.5 km and 10 km with retries capped at three seconds. Set `SURGE=false` to disable this adjustment. Per-process fixed one-minute limits separate support, location, payment, provisioning and normal traffic. Multiple API replicas would need a shared limiter for an aggregate quota.

**How is ETA calculated?** Before assignment, estimates include preparation and pickup time where available. During travel the server estimates road distance as 1.3 times great-circle distance and speed as 330 metres per minute. Pickup adds two minutes per stop. Prior drop-offs add a minute each. READY without a rider or a stale assigned rider yields null. The 35-minute promise is set at checkout. The map shows straight connections, not turn-by-turn navigation. Neither traffic nor weather data is inferred.

**What powers support?** A local multinomial Naive Bayes classifier chooses get_order or explain_delay by default. Both tools enforce scoped reads. Only recorded state, timestamps and estimates populate the answer. The delay tool returns relevant dispatch evidence when available. Unsupported questions can return 400. For optional LLM selection, deploy the Worker in `ai/` using a Workers AI binding, configure its private AI_ROUTER_TOKEN secret and supply the same token and AI_ROUTER_URL to NestJS. The router receives the question and has no database access. Selection outside the two allowed tools, model quota errors and timeouts fall back to the local model. A free account and deployment are still needed for that mode.

## Reproduce the checks

Start Compose, then run these commands on the host from the repository root with the generated .env file. The integration suite connects to the same test database as the API to model time passage. Use a test environment. The browser check needs local Chrome or a CHROME_PATH override.

```sh
npm ci
npm run build
npm test
npm run test:browser
npm run simulate -- 200 15
npm run simulate -- 300 120
npm run test:capacity
node scripts/recovery.mjs
```

The first simulator argument is order count and the second is the order arrival window in seconds. Both use 100 moving riders. The recovery script deliberately stops and restarts the local worker and waits through a real timeout. The saturation script holds all assigned deliveries until every slot is occupied and cancels its own synthetic orders afterward. See [measured results](docs/verification.md).

## Deploy

[northflank.json](northflank.json) describes a deployment to an existing project. Set PROJECT_ID to the intended project ID, review the selected free allocations and run the template manually. It builds main directly from this public repository and connects a private PostgreSQL 17 addon. A restricted runtime secret group supplies DATABASE_URL and a generated JWT secret. Keep that signing secret stable when updating the service. The single service runs the web UI, API and an asynchronous queue consumer. The GitHub Actions workflow tests the code, builds the runtime container and checks its contents without publishing any packages.

Use the root Dockerfile for a web service and a worker. Keep both in the same region as the PostgreSQL database. On Northflank select the free Sandbox and verify the combined resource allowance before provisioning. Configure the app service for HTTP port 3100 with HTTPS ingress, no response buffering for SSE and health path `/api/health`. The worker has no public port and uses `node dist/worker.js`. Both services need a direct session-capable database URL. Avoid transaction pooling for the LISTEN connection.

| Variable | Setting |
|---|---|
| DATABASE_URL | Private PostgreSQL connection string. Use provider TLS settings and enable PostGIS. |
| JWT_SECRET | One private random secret with at least 32 characters, shared across replicas. |
| WEBHOOK_SECRET | Required evaluation secret from the brief. Replace for other environments. |
| ENABLE_EVAL, ENABLE_DEMO | Set both to true for the submission. Disable public provisioning outside the exercise. |
| RUN_WORKER | false on a dedicated API service, true to run a queue consumer alongside the API in one container. |
| WORKER_CONCURRENCY | Defaults to 4 consumer loops per worker process. |
| AI_ROUTER_URL, AI_ROUTER_TOKEN | Optional model router, as above. |

Keep .env and deployment credentials out of version control. After deployment, verify the public docs, demo, hooks, signatures and streaming through the ingress. The exercise uses synthetic actors, mock payments and a public test secret. It is unsuitable for real payments or real customer data. Demo and evaluation records persist until the development database is retired. [Original artwork and prompts](ARTWORK.md).
