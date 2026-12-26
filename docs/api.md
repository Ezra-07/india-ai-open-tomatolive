# Tomato Live API

[Live Swagger UI](https://tomato-live-ezra07.eastasia.cloudapp.azure.com/docs) · [Machine-readable OpenAPI](https://tomato-live-ezra07.eastasia.cloudapp.azure.com/docs-json) · [Local setup](../README.md#quick-start) · [Executable HTTP example](../scripts/smoke.mjs)

The hosted API uses `https://tomato-live-ezra07.eastasia.cloudapp.azure.com` as its origin. Local Compose exposes the same routes at `http://127.0.0.1:3101`, including [Swagger UI](http://127.0.0.1:3101/docs).

Requests use JSON. Protected endpoints require `Authorization: Bearer <token>`. Resource IDs are UUIDs. Money is integer paise. Coordinates are decimal degrees. Response timestamps are UTC ISO strings.

## Route index

| Method | Path | Authorization | Success |
| --- | --- | --- | --- |
| POST | `/api/eval/actors` | Public with `ENABLE_EVAL=true` | 201, isolated market and actor tokens |
| POST | `/api/orders` | Customer and `Idempotency-Key` | 201, order including `id`, `status`, `total` |
| POST | `/api/payments/webhook` | `X-Signature` | 200, payment recorded |
| POST | `/api/orders/:id/status` | Authorized participant for transition | 200, updated order |
| POST | `/api/riders/:id/location` | Same rider | 201, latest position |
| GET | `/api/riders/:id/offers` | Same rider | 200, open offers |
| POST | `/api/riders/:id/offers/:offerId/accept` | Same rider | 201, assigned order |
| GET | `/api/orders/:id` | Customer, restaurant, assigned rider or market admin | 200, current snapshot |
| GET | `/api/orders/:id/track` | Same as order read | 200, SSE stream |
| POST | `/api/support/ask` | Owning customer or market admin | 201, grounded answer and tool name |

Additional routes include `GET /api/health` for database connectivity, `GET /api/me` for the caller, `GET /api/orders` for up to 500 visible orders and `GET /api/ops` for the market admin. The demo launcher uses `POST /api/demo` and `POST /api/payments/demo/:id` when `ENABLE_DEMO=true`.

## Provision a test market

```http
POST /api/eval/actors
Content-Type: application/json

{"riders":2,"restaurants":1,"customers":1,"near":{"lat":12.9716,"lng":77.5946},"rider_capacity":2}
```

The response gives each actor an ID and a 24-hour JWT. The following excerpts use placeholders for generated values.

```json
{
  "riders": [
    { "id": "<rider-1>", "token": "<jwt-1>", "capacity": 2 },
    { "id": "<rider-2>", "token": "<jwt-2>", "capacity": 2 }
  ],
  "restaurants": [{ "id": "<restaurant>", "token": "<jwt-3>" }],
  "customers": [{ "id": "<customer>", "token": "<jwt-4>" }]
}
```

All actors in a scenario must come from the same response. Each call supports 0–500 riders, 0–100 restaurants and 0–1,000 customers. Capacity is 1–10 and defaults to 2. The restaurant and customer start at `near`. A rider enters the search after the first online ping.

## Create and pay

```http
POST /api/orders
Authorization: Bearer <customer-token>
Idempotency-Key: lunch-001
Content-Type: application/json

{"restaurant_id":"<restaurant>","total":34900,"delivery_location":{"lat":12.985,"lng":77.601}}
```

```json
{"id":"<order>","status":"PLACED","total":34900,"payment":"PENDING","dispatch":"IDLE"}
```

The same customer, key and JSON body return the original creation response, even if the order has since progressed. A different body with the same key returns 409. The key must contain 1–180 characters after trimming.

Evaluation orders may use a total or priced lines such as `"items":[{"name":"Margherita","unit_price":34900,"quantity":1}]`. Demo orders require menu item IDs and use server prices. A conflicting total is rejected. Delivery defaults to the customer's seeded position.

### Signed webhook

`POST /api/payments/webhook` accepts `{"id":"<event>","type":"payment.succeeded","data":{"order_id":"<order>","amount":34900}}`. Send `X-Signature: t=<unix seconds>,v1=<hex digest>`. The digest is HMAC-SHA256 over the timestamp, a literal period and the exact JSON bytes. Use the configured test environment's webhook key.

```js
import { createHmac, randomUUID } from "node:crypto";

async function pay(base, order) {
  const body = JSON.stringify({
    id: randomUUID(),
    type: "payment.succeeded",
    data: { order_id: order.id, amount: order.total }
  });
  const t = Math.floor(Date.now() / 1000);
  const digest = createHmac("sha256", process.env.WEBHOOK_SECRET)
    .update(t + "." + body)
    .digest("hex");
  return fetch(base + "/api/payments/webhook", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Signature": "t=" + t + ",v1=" + digest
    },
    body
  });
}
```

An invalid signature or timestamp more than 300 seconds away returns 401. An amount mismatch, repeated event ID or second successful payment for the order returns 409. Cancelled orders that receive a valid payment enter `REFUND_PENDING`. No money moves in this demo.

## Order transitions

Send `{"status":"ACCEPTED"}` to `POST /api/orders/:id/status`. A cancellation can include a `reason` string up to 240 characters.

| From | To | Actor and precondition |
| --- | --- | --- |
| `PLACED` | `ACCEPTED` | Owning restaurant after payment succeeds |
| `ACCEPTED` | `READY` | Owning restaurant, enqueues dispatch |
| `READY` | `PICKED_UP` | Assigned rider |
| `PICKED_UP` | `DELIVERED` | Assigned rider, releases the slot |
| `PLACED`, `ACCEPTED` | `CANCELLED` | Owning customer, restaurant or market admin |
| `READY` | `CANCELLED` | Owning restaurant or market admin |

`DELIVERED` and `CANCELLED` are terminal. Attempting a skipped or reversed transition returns 409. The restaurant's order acceptance and a rider's offer acceptance are separate actions.

## Rider location and offers

Send `{"lat":12.9716,"lng":77.5946}` to `POST /api/riders/:id/location` every five seconds. An optional `timestamp` accepts an ISO date-time with time zone, Unix seconds or milliseconds. To go offline immediately, include `"online":false` with the coordinates. A silent rider becomes ineligible after 60 seconds.

Poll `GET /api/riders/:id/offers` with the rider token. Only active pending offers appear. The response includes pickup and delivery coordinates and the expiry.

```json
{"offers":[{"offer_id":"<offer>","order_id":"<order>","expires_at":"2026-12-26T10:00:30.000Z"}]}
```

Send `{}` to `POST /api/riders/:id/offers/:offerId/accept` before expiry. The returned order has `status=READY`, `dispatch=ASSIGNED` and the accepting rider's ID. A repeat while that assignment remains active returns the existing order. Expired offers return 409.

## Live tracking

Use the same credentials as `GET /api/orders/:id`. The stream sends an immediate snapshot and subsequent changes. With the URL, customer token and order ID set in the shell, the stream can be inspected using curl.

```sh
curl -N -H "Authorization: Bearer $CUSTOMER_TOKEN" "$BASE_URL/api/orders/$ORDER_ID/track"
```

Example SSE frame, abbreviated for readability.

```text
data: {"id":"<order>","status":"PICKED_UP","total":34900,"rider_location":{"lat":12.976,"lng":77.595,"seen_at":"2026-12-26T10:02:00.000Z"},"eta_minutes":6,"delay_reason":null}

```

Browsers can use streaming fetch to send the bearer header. Ignore heartbeat comments beginning with `:`. Reconnect for a new snapshot. `rider_location` and `eta_minutes` may be null. The [ETA rules](../ARCHITECTURE.md#eta) specify when estimates are available.

## Support tools

```http
POST /api/support/ask
Authorization: Bearer <customer-token>
Content-Type: application/json

{"order_id":"<order>","question":"Where is my order?"}
```

```json
{
  "answer": "Your rider has picked up the order and is on the way. Estimated arrival in 6 min.",
  "order_status": "PICKED_UP",
  "eta_minutes": 6,
  "delay_reason": null,
  "tools": ["get_order"],
  "model": "workers-ai"
}
```

A delay request such as `{"order_id":"<order>","question":"Why is it late?"}` calls `explain_delay` and includes an `evidence` field containing the latest relevant dispatch event or null. Tool names are returned in `tools`. The model chooses the operation. The service supplies the facts.

`model` reports `workers-ai` for Cloudflare tool selection and `local-bayes` for the offline fallback. The hosted service sends the question text to Cloudflare, so keep personal details out of questions. The server looks up the authorized order separately. [Run the hosted check](verification.md#hosted-support-checks) to compare responses with stored status, ETA and delay signals.

## Errors and limits

```json
{"error":{"code":"OFFER_EXPIRED","message":"The 30-second offer window has ended."}}
```

Validation can add `error.fields` with a path and message per issue.

| HTTP status | Meaning |
| --- | --- |
| 400 | Invalid fields, stale sample or unsupported support request |
| 401 | Missing or invalid JWT, invalid or stale webhook signature |
| 403 | Wrong role or another participant's resource in the same market |
| 404 | Missing resource, different market or disabled route |
| 409 | State conflict, expired offer, older position, key conflict or payment replay |
| 429 | Rate limit reached |

Limits apply per handler in fixed 60-second windows. Authenticated routes use the actor ID. Location allows 100 requests, support 30 and other protected routes 3,000. Public routes use the IP visible to the API. Provisioning allows 60 per handler, health 1,200 and webhooks 4,000. Each API process keeps its own counters.
