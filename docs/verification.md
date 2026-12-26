# Verification

## Azure deployment

The [public app](https://tomato-live-ezra07.eastasia.cloudapp.azure.com/) served the React frontend, [Swagger UI](https://tomato-live-ezra07.eastasia.cloudapp.azure.com/docs), OpenAPI JSON and health check over HTTPS. The API, dispatch worker, PostGIS and Caddy ran on a single Azure VM with two vCPUs and 4 GiB of RAM.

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

### Hosted support checks

The hosted smoke test passed with `EXPECT_REMOTE_AI=true`. Cloudflare Workers AI selected `get_order` for tracking and `explain_delay` for a delay question. Both answers matched the `PICKED_UP` status on the customer's live stream. With an unpaid order, the delay signal was `PAYMENT_PENDING`. Another customer's request returned HTTP 403.

The [support check](../scripts/support-check.mjs) runs independently of the payment webhook. It creates two customers and two orders, cancels one, asks simultaneous questions and checks each answer against its own order. It also verifies that each customer is denied access to the other order. Run from the repository root after `npm ci`. The credentials for Cloudflare stay on the API server.

```sh
BASE_URL=https://tomato-live-ezra07.eastasia.cloudapp.azure.com EXPECT_REMOTE_AI=true node scripts/support-check.mjs
```

The strict check fails on a fallback. During setup, some requests used `local-bayes`. A diagnostic sample recorded five provider calls between 958 and 1,452 ms and a sixth at 4,492 ms. The API now waits up to five seconds for inference. Timeout, quota and invalid-output cases still use local selection. Every response uses a fresh database read.

### Hosted dispatch checks

The [dispatch check](../scripts/dispatch-check.mjs) used four fresh markets over HTTPS. It needs the mock webhook key for the target environment, evaluation provisioning and surge enabled. It uses no direct database access.

| Scenario | Observed result |
| --- | --- |
| Batching | One rider accepted two orders from different customers before pickup and delivered both. |
| Surge | Three waiting orders and one slot triggered an offer to a rider about 8.8 km away, outside the initial 3 km radius. The order reported `surge: true`. |
| Rate limiting | The same rider's 101st location request in one minute returned `429 RATE_LIMIT`. A second rider could still update. |
| Timeout | The nearest rider let an offer expire. After 30 seconds that rider received `409 OFFER_EXPIRED` and the next rider accepted and delivered the order. |

## Local verification

Tested on 26 December 2026. The Docker Compose stack used one NestJS API, one separate worker process with four consumer loops, and PostgreSQL 17 with PostGIS. HTTP requests used loopback. These timings apply to this test machine and these synthetic routes. Public ingress, free-tier limits, real GPS and the optional Cloudflare model were outside the test.

### Results

| Scenario | Created | Riders | Delivered | First offer p95 | Acceptance p95 | Peak occupied slots per rider |
|---|---:|---:|---:|---:|---:|---:|
| Evaluation arrival profile, 120 seconds | 300 | 100 | 300 | 275.2 ms | 1,049 ms | 2 |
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

## Reproduction

Run these commands from the repository root after the [local setup](../README.md#quick-start). The [HTTP smoke check](../scripts/smoke.mjs) verifies the public pages, exact OpenAPI paths and headers, an isolated delivery, webhook rejection and replay handling, SSE position changes, both tool names and the final order. It also passed on a second Compose project initialized with fresh credentials and storage.

```sh
npm ci
npm run smoke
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
