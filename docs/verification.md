# Verification

## Dispatch benchmark

This historical benchmark used a single Azure VM with two vCPUs and 4 GiB of RAM. It ran the React build, NestJS API, dispatch worker, PostGIS and Caddy. The [local setup](../README.md#quick-start) runs the application without the HTTPS proxy.

The [simulator](../scripts/simulator.mjs) sent 300 synthetic orders over 120 seconds to the public endpoint. Its 100 riders sent 2,400 location updates. All 300 orders reached `DELIVERED`, each with a distinct order ID and a single rider assignment. The run took 132 seconds including the final deliveries. [Raw simulator output](run-azure-300.json)

| Metric | Result |
| --- | ---: |
| 95th percentile time from ready to first offer | 260.5 ms |
| Median time from ready to accepted | 882 ms |
| 95th percentile time from ready to accepted | 1,295 ms |
| Peak simultaneous orders per rider | 2 |
| Duplicate assignments | 0 |
| Overlapping offers for the same order | 0 |
| Capacity violations | 0 |
| Simulator errors | 0 |

The [SQL audit](../scripts/audit.sql) measured first-offer latency and checked the committed assignment events and offer intervals, including pending reservations. The simulator calculates acceptance times from the server's `ready_at` and `assigned_at` timestamps. These include the simulated riders' offer polling interval. The test used accelerated trips and synthetic GPS updates over a single two-minute arrival window.

The [HTTP test](../scripts/smoke.mjs) verified the documented routes and headers, idempotent order creation, the payment gate, rejection of altered and replayed webhooks, dispatch, SSE movement and ETA, both support tools and delivery. The [browser test](../scripts/browser.mjs) completed a separate order in a clean Chrome session across all four roles at desktop and phone widths.

### Dispatch checks

The [dispatch check](../scripts/dispatch-check.mjs) exercised four isolated markets over HTTPS. To reproduce it locally, run `node scripts/dispatch-check.mjs` after setup and `npm ci`. It uses the generated webhook key, `ENABLE_EVAL=true` and `SURGE=true`. It needs no direct database access.

| Scenario | Observed result |
| --- | --- |
| Batching | One rider accepted two orders from different customers before pickup and delivered both. |
| Surge | Three waiting orders and one slot triggered an offer to a rider about 8.8 km away, outside the initial 3 km radius. The order reported `surge: true`. |
| Rate limiting | The same rider's 101st location request in one minute returned `429 RATE_LIMIT`. A second rider could still update. |
| Timeout | The nearest rider let an offer expire. After 30 seconds that rider received `409 OFFER_EXPIRED` and the next rider accepted and delivered the order. |

## Local verification

The Docker Compose stack used one NestJS API, one separate worker process with four consumer loops, and PostgreSQL 17 with PostGIS. HTTP requests used loopback. These timings apply to this test machine and these synthetic routes. The test excluded public network latency, real GPS and remote model inference.

### Results

| Scenario | Created | Riders | Delivered | First offer p95 | Acceptance p95 | Peak occupied slots per rider |
|---|---:|---:|---:|---:|---:|---:|
| Steady arrivals, 120 seconds | 300 | 100 | 300 | 275.2 ms | 1,049 ms | 2 |
| Faster arrival profile, 15 seconds | 200 | 100 | 200 | 112.4 ms | 983 ms | 2 |
| Hold all slots, then release one | 300 | 100 | Intentionally held | 707.3 ms | — | 2 |

The first two runs used synthetic five-second movement updates, roughly one-second offer polling and accelerated deliveries. Arrival duration is distinct from completion time. They finished in 130 and 26 seconds respectively. Latencies start at READY. First-offer latency covers only orders that received an offer. The saturation profile held 200 assignments, verified that the remaining 100 waited, cancelled one assignment, verified that a waiting order received the new offer, then cancelled its remaining test data.

For each of these markets the SQL history audit found **zero** orders with multiple assignment events, **zero** orders with overlapping offer lifetimes and **zero** reservation counts above capacity. It reconstructs occupation from offer creation and closure timestamps, including pending reservations. At the end both open offers and jobs were zero.

```sh
docker compose exec -T db psql -X -v ON_ERROR_STOP=1 -U tomato -d tomato < scripts/audit.sql
```

- [Raw 300-order result](run-300.json) and [raw 200-order result](run-200.json)
- The restart test stopped the worker, committed READY via HTTP and observed no synchronous offer. Starting the worker recovered the order. The second rider saw an offer 30.463 seconds after the first offer was observed. The late first rider received 409. The delay tool reported OFFER_TIMEOUT. The second rider delivered the order.
- Ten integration tests passed, covering concurrent idempotent creation, exact raw-body verification and replays, cross-account denials, online filtering, repeated accept calls, SSE movement, cancellation contention, slot release, stale pings, surge, route compatibility and rate limiting.
- Seven [provider tests](../tests/support.test.mjs) cover native and chat-completion function calls, invalid output and outage fallback, private Worker authentication, offline behavior, overlapping questions and recovery after failure. These checks require no external credentials.
- A headless Chrome test followed one paid order across all four roles. It checked mobile and desktop layouts, the customer SSE status, a support answer, admin visibility, pickup and delivery. The test detected no JavaScript exceptions or horizontal overflow at the checked widths.
- The fallback PostgreSQL earthdistance implementation also completed 300 and 200 orders locally with zero simulator-reported duplicate assignments and capacity violations.

### Support checks

The [support check](../scripts/support-check.mjs) creates two customers with separate orders, cancels one order and asks simultaneous questions. It compares each result with the current order status, ETA and delay signal. It verifies both `get_order` and `explain_delay` and checks that each customer gets HTTP 403 for the other customer's order. The default run needs no provider credentials.

With [remote inference configured](deployment.md#optional-cloudflare-workers-ai), use `EXPECT_REMOTE_AI=true node scripts/support-check.mjs` to fail the check if either tool uses the local fallback.

## Reproduction

Run these commands from the repository root after the [local setup](../README.md#quick-start). The [HTTP smoke check](../scripts/smoke.mjs) verifies the public pages, exact OpenAPI paths and headers, an isolated delivery, webhook rejection and replay handling, SSE position changes, both tool names and the final order. It also passed on a second Compose project initialized with fresh credentials and storage.

```sh
npm ci
npm run build
npm run smoke
node scripts/support-check.mjs
node scripts/dispatch-check.mjs
npm test
npm run test:browser
npm run simulate -- 200 15
npm run simulate -- 300 120
npm run test:capacity
node scripts/recovery.mjs
docker compose exec -T db psql -X -v ON_ERROR_STOP=1 -U tomato -d tomato < scripts/audit.sql
```

The [simulator](../scripts/simulator.mjs) reports client-observed order counts and acceptance latency. The [SQL audit](../scripts/audit.sql) separately measures first-offer latency and checks committed reservation intervals. It lists markets with at least 200 orders. The [capacity check](../scripts/capacity.mjs) and [restart check](../scripts/recovery.mjs) change test state and should run on a disposable local stack.

## UI captures

[Desktop landing](landing.png) · [Phone landing](mobile.png) · [Menu and cart](cart.png) · [Kitchen](kitchen.png) · [Offer](offer.png) · [Live order](tracking.png) · [Operations](ops.png)
