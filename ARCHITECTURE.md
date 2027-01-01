# Tomato Live architecture

A restaurant marks a paid ticket `READY`. The API commits the order and its dispatch job together. A worker finds an eligible rider and reserves a capacity slot. Acceptance binds the rider to the order. Customers receive a new snapshot as the order moves through pickup and delivery.

## System diagram

```mermaid
flowchart LR
    C[Customer] -->|Orders and support| API
    K[Restaurant] -->|Accept and mark ready| API
    R[Rider] -->|GPS, offers and delivery| API
    A[Operations] -->|Fleet and delays| API
    P[Mock payment provider] -->|Signed webhook| API
    subgraph App["NestJS application"]
        API[HTTP API and JWT guard]
        SSE[SSE gateway]
        T[Support tools]
        API --> T
    end
    subgraph PG["PostgreSQL"]
        D[(Orders, payments and events)]
        Q[(Dispatch jobs)]
        L[(Locations, slots and offers)]
    end
    API -->|Order transaction| D
    API -->|Enqueue on READY| Q
    API -->|Upsert or accept| L
    W[Async worker] -->|Claim due work| Q
    W -->|Search and reserve| L
    W -->|Record offer events| D
    D -->|Notify after commit| SSE
    L -->|Position signals| SSE
    SSE -->|Order snapshots| C
    T -->|Authorized reads| D
    T -->|Location and offer evidence| L
```

The [API](src/main.ts) serves the React build, JSON routes, Swagger and the event stream on one origin. [Compose](compose.yaml) runs [the worker](src/worker.ts) in a second container from the same image. With `RUN_WORKER=true`, consumer loops run alongside the API. In both layouts, the queue is persistent and the status request returns independently of rider selection.

## Data model

Each provisioning request creates an isolated market identified by `actors.space`. The signed token contains the actor ID, market, role and demo flag. Order reads verify market and ownership. Admin access is scoped to the same market.

```mermaid
erDiagram
    ACTORS ||--o{ ORDERS : customer
    ACTORS ||--o{ ORDERS : restaurant
    ACTORS o|--o{ ORDERS : assigned_rider
    ACTORS ||--o{ REQUESTS : retries
    ACTORS ||--o| LOCATIONS : reports
    ACTORS ||--o{ SLOTS : owns
    SLOTS ||--o{ OFFERS : reserves
    ORDERS ||--o{ OFFERS : receives
    ORDERS ||--o| JOBS : schedules
    ORDERS ||--o| PAYMENTS : settles
    ORDERS ||--|{ EVENTS : records
```

| Table | Key and responsibility |
| --- | --- |
| `actors` | UUID `id`. Role, market, capacity, base location and demo menu. |
| `requests` | Primary key `(customer_id, key)`. Stores the original JSON body and creation result for retries. |
| `orders` | UUID `id`. Customer, restaurant, optional rider, amount in paise, destination, lifecycle, payment, dispatch state and timestamps. |
| `payments` | Primary key `event_id`, unique `order_id`. One successful payment record per order. |
| `locations` | Primary key `rider_id`. Latest coordinates, device sample time, effective freshness time and online flag. |
| `slots` | Primary key `(rider_id, slot)`. One row per unit of rider capacity, created with the rider. |
| `offers` | UUID `id`. Order, rider slot, state, creation, expiry and closure times. A composite foreign key requires a real slot. |
| `jobs` | Primary key `order_id`, index on `due`. Retry time, failure count and last error. |
| `events` | Increasing `id`, indexed by order and ID. Committed lifecycle and dispatch history. |

[Schema and indexes](sql/001.sql) · [Migrations and database helpers](src/db.ts). An advisory transaction lock serializes migration on startup. The `migrations` table records which spatial extension was selected.

## Payment and order lifecycle

```mermaid
stateDiagram-v2
    [*] --> PLACED
    PLACED --> ACCEPTED: paid and accepted by restaurant
    ACCEPTED --> READY: restaurant queues dispatch
    READY --> PICKED_UP: assigned rider
    PICKED_UP --> DELIVERED: assigned rider
    PLACED --> CANCELLED
    ACCEPTED --> CANCELLED
    READY --> CANCELLED: restaurant or admin
    DELIVERED --> [*]
    CANCELLED --> [*]
```

- **Creation.** The [order transaction](src/orders.ts) inserts a customer/key pair with conflict handling. Concurrent retries wait for the first transaction. Equal JSONB returns the stored creation result. A different body returns `409 IDEMPOTENCY_CONFLICT`. A rollback removes the reservation.
- **Payment.** The verifier checks HMAC-SHA256 over the timestamp, a period and the raw bytes using a constant-time comparison. The allowed clock skew is five minutes. A row lock protects the amount check and payment write. Uniqueness on event and order IDs prevents repeated effects. Payment changes `payment` to `PAID`. A separate restaurant action changes `status` to `ACCEPTED`.
- **Cancellation.** A customer may cancel through `ACCEPTED`. The restaurant and market admin may also cancel at `READY`. Cancellation closes open offers and deletes the job in the same transaction. A paid cancellation or a valid late payment sets `REFUND_PENDING`. The mock provider does not settle refunds.
- **Dispatch.** An order stays `READY` during search, offer and assignment. The separate `dispatch` field moves through `IDLE`, `SEARCHING`, `OFFERED`, `ASSIGNED` and `CLOSED`. Delivery and cancellation are terminal.

## Dispatch under contention

[Dispatch implementation](src/dispatch.ts) · [Race tests](tests/flow.test.mjs) · [Occupancy audit](scripts/audit.sql)

1. The worker selects a due job ordered by `due` and locks the associated order with `FOR UPDATE OF o SKIP LOCKED`. Concurrent consumers can work on other orders. A crash before commit leaves the job available.
2. The spatial query filters to the same market, fresh riders, available slots, radius and retry cooldown. It ranks by distance to the restaurant, then rider ID. A candidate locked by a competing worker can be skipped.
3. The worker locks the candidate's actor row and rechecks the slot and location using a fresh read-committed snapshot. It checks compatibility with pending and accepted trips, inserts a pending offer, records an event and schedules the job to revisit expiry or rider silence.
4. The [accept route](src/riders.ts) looks up the rider's own offer, locks the order and rider in that order, checks eligibility and updates the offer in place. The same transaction assigns the rider, deletes the job and records `ASSIGNED`. A repeated acceptance of the same active assignment returns the existing order.

Two partial unique indexes apply to **both** `PENDING` and `ACCEPTED` rows.

| Constraint | Invariant |
| --- | --- |
| `one_active_order` on `order_id` | An order has at most one live reservation or assignment. |
| `one_slot` on `(rider_id, slot)` | A slot holds at most one live order. The slot foreign key caps a rider at their provisioned capacity. |

A rider with two slots and two pending offers has zero free slots. Accepting either offer consumes no additional slot. Expiry, cancellation and delivery close the corresponding reservation.

### Timeout and recovery

The database assigns each offer a 30-second deadline. The acceptance update requires `expires_at > clock_timestamp()` after lock acquisition. A late request fails with HTTP 409 even if the worker is paused. The next due pass closes the old offer, records the reason and excludes that rider from this order for 45 seconds. It can then offer the order to the next candidate. A rider who goes silent **after acceptance** remains assigned and appears as offline to operations.

A worker with no due job backs off from 150 to 750 ms. A failed attempt rolls back and records a retry three seconds later when possible. Operators can inspect queue depth and failures through `GET /api/ops`. There is no dead-letter queue. Repeated failures require investigation.

### Search, batching and surge

- A normal search expands from 3 km to 6.5 km and then 10 km after unsuccessful attempts. Retries wait one, two and then at most three seconds.
- When at least three orders are searching and their count exceeds fresh free slots in the market, the worker starts at 10 km and retries every second. Distance ranking and capacity checks still apply. `SURGE=false` disables this adjustment.
- With the default capacity of two, a second order can share the route when pickups are within 1.8 km and destinations within 3.5 km. If food is already on board, the new pickup must also be within 1 km of the rider. The rider view lists outstanding pickups first, followed by deliveries in assignment order. This proximity heuristic can miss better routes on a real road network.

## Location and realtime tracking

[Rider ingestion](src/riders.ts) updates a single row per rider. Samples older than the stored sample cannot replace it. The API rejects samples at least 60 seconds old or more than five seconds in the future. Freshness uses the earlier of the sample and database receipt times. Explicit offline updates wake pending jobs. Every eligibility query checks the online flag and the 60-second cutoff.

With five-second pings, 100 riders produce roughly 20 location writes per second. PostGIS uses a GiST geography index with `ST_DWithin` for radius filtering and `ST_Distance` for ranking. A fresh database without PostGIS uses an indexed `earth_box` query plus an exact `earth_distance` check. The latest-position model bounds row count by riders. It trades away historical GPS replay. Index churn, vacuum, queue pressure and subscription count still affect throughput.

[Tracking](src/tracking.ts) authorizes a snapshot before opening the SSE stream. A PostgreSQL `LISTEN` connection receives order IDs after the corresponding transaction commits. Pings signal only the rider's active orders. Each subscriber rereads a consistent snapshot in a short repeatable-read transaction. A refresh immediately after subscription covers the initial read race.

A 15-second heartbeat triggers a refresh to recover missed signals and detect stale positions. The gateway coalesces refreshes for slow clients and skips identical snapshots. Reconnection returns the current state and lifecycle history. A dedicated database connection is needed for `LISTEN`.

### ETA

The delivery promise is 35 minutes after placement. Before assignment, a paid order in preparation uses the remaining portion of a 15-minute prep estimate with a two-minute floor, five pickup minutes and estimated travel. After assignment, the server sums the route through outstanding pickups and earlier deliveries to the requested destination.

```text
travel minutes = route distance in metres × 1.3 / 330
stop minutes   = 2 × outstanding pickups + 1 × earlier deliveries
ETA            = max(1, ceil(travel minutes + stop minutes))
```

Distances use great-circle segments. The multiplier approximates road distance. Unpaid, cancelled, unassigned ready and offline-rider orders have a null ETA. Delivered orders return zero. The estimate excludes live traffic and turn-by-turn routing.

## Support and delay classification

`POST /api/support/ask` checks access before selecting a tool. The [router](src/intent.ts) selects only `get_order` or `explain_delay`. Both tools perform a second authorized read using the request's order ID. The second tool also returns the latest matching dispatch event, if present. The server assembles the answer from those facts. Model output cannot set the order ID, modify an order or supply a status.

By default a local multinomial Naive Bayes classifier selects the tool. An optional [Cloudflare integration](docs/deployment.md#optional-cloudflare-workers-ai) calls Workers AI directly or through a [private Worker](ai/worker.js). Both use the same [IBM Granite tool definitions](src/model.ts). With remote inference, the only request-specific content sent to Cloudflare is the question text. The service omits stored order details, customer tokens and location data. It accepts one recognized tool name and ignores generated arguments and free text.

Concurrent requests using the same preset question share a pending inference within one API process. The entry is removed as soon as the call finishes or fails. Custom questions always run independently. Each request still performs its own authorized tool call, so customers never share an order snapshot or an answer.

If the provider times out after five seconds, reaches its quota or returns invalid output, the API falls back to the local classifier. The classifier uses English examples and can misclassify unfamiliar phrasing. Unsupported input can return HTTP 400. The response identifies the path taken as `workers-ai` or `local-bayes`.

Operations and support use the same ordered rules. Finished orders have no current delay signal.

| Signal | Evidence |
| --- | --- |
| `RIDER_OFFLINE` | Assigned rider has no fresh position, or a pending offer closed after loss of location. |
| `PAYMENT_PENDING` | A placed order is awaiting payment. |
| `RESTAURANT_DELAY` | More than 15 whole minutes have elapsed in placement or preparation. |
| `OFFER_TIMEOUT` | An unassigned ready order has an expired offer with a timeout event. |
| `NO_RIDERS_AVAILABLE` | A search retried without finding an eligible rider. |
| `PICKUP_DELAY` | More than 10 whole minutes have elapsed since assignment without pickup. |
| `DELIVERY_DELAY` | A picked-up order is past its promise. The underlying cause remains unconfirmed. |

A signal can precede the delivery deadline. The separate `late` field compares the current time to `promised_at` for unfinished orders. The service does not infer weather, traffic or rider intent.

## Operational trade-offs

| Choice | Benefit | Limit and next step |
| --- | --- | --- |
| PostgreSQL queue and spatial index | One transaction covers order state, reservations and retries. No cross-store reconciliation. | Queue polling and location writes share database capacity. Measure due-job lag, write latency and hot-market queries before splitting services. |
| Transactional notifications and SSE | A single authenticated HTTP connection delivers full current state and handles reconnects. | Snapshots cost reads per subscriber. Coalescing by order could reduce read load for popular streams. |
| Per-process [request limits](src/auth.ts) | Constant-time checks with expiring 60-second buckets. | Replicas multiply the effective quota. A shared limiter and verified ingress client addresses are needed for a fleet-wide quota. |
| Isolated demo markets | Visitors can exercise all four roles without sharing orders. | Tokens live in browser storage. Synthetic records persist until database cleanup. Public provisioning and mock checkout belong in a test environment. |

The [verification report](docs/verification.md) documents the measured workload. Production sizing for 50,000 orders per day would also require sustained peak traffic, retention, availability and recovery tests.
