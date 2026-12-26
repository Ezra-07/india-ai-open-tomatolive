# Configuration and deployment

[Quick start](../README.md#quick-start) · [Configuration template](../.env.example) · [Dockerfile](../Dockerfile) · [Compose](../compose.yaml)

## Local configuration

`node scripts/setup.mjs` uses the Node standard library to generate three independent random values for the database, JWTs and mock payment signatures. It writes a private `.env` once. The file is excluded from Git and the Docker build context. Keep the same database password while reusing an initialized Compose volume.

For an existing local installation, set `POSTGRES_PASSWORD` in the private `.env` to match the password already used by the local `DATABASE_URL`. Changing only the environment after PostgreSQL has initialized does not change an existing database role's password.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Connection string for host-side tests, standalone Node services or a managed deployment. Compose constructs an internal URL using the `db` service. |
| `POSTGRES_PASSWORD` | Password used by local Compose services. The generated value is also embedded in the local host connection URL. |
| `JWT_SECRET` | Shared signing key, at least 32 characters in production. Keep stable across restarts. |
| `WEBHOOK_SECRET` | HMAC key shared by the mock provider and API. The setup script generates a local key. The evaluation service requires the organizer-specified value in its runtime secrets. |
| `PORT`, `BASE_URL` | Standalone Node port, default 3100, and HTTP client origin. Local Compose exposes the web app at `http://127.0.0.1:3101`. |
| `ENABLE_DEMO` | `true` enables fresh four-role accounts, menu data and mock checkout. |
| `ENABLE_EVAL` | `true` enables isolated markets via `POST /api/eval/actors`. |
| `RUN_WORKER` | `true` runs an asynchronous consumer with the API. Compose overrides this to `false` and starts a dedicated worker. |
| `WORKER_CONCURRENCY` | Number of consumer loops per worker process, default 4. |
| `SURGE` | Set to `false` to disable faster searches when demand exceeds available slots. |
| `CLOUDFLARE_ACCOUNT_ID`, `WORKERS_AI_TOKEN` | Optional direct Workers AI account ID and inference token. Keep these on the API server. |
| `AI_ROUTER_URL`, `AI_ROUTER_TOKEN` | Alternative private Worker endpoint and bearer token. Leave both provider pairs empty for local inference. |

## Source development

From the repository root after generating `.env`, start only the database and run the API with its built-in worker.

```sh
docker compose up -d --wait db
npm ci
npm run dev
```

In a second terminal, run `npm run web`. Vite serves the frontend on port 5173 and proxies `/api` and `/docs` to port 3100. Local PostgreSQL is bound to loopback port 55432. With this layout use `BASE_URL=http://127.0.0.1:3100 npm test`. For the HTTP smoke test and Chrome flow, use the compiled frontend served by NestJS or the full Compose stack.

## Runtime layout

The root image serves the built web app from `web/dist` and listens on port 3100 by default. The process runs as the unprivileged Node user. Two deployment layouts are supported.

| Layout | API command | Consumer |
| --- | --- | --- |
| Single service | `node dist/main.js` | `RUN_WORKER=true` |
| Separate processes | `RUN_WORKER=false node dist/main.js` | `node dist/worker.js` with no public port |

Use a private PostgreSQL connection in the same region. A persistent session is required for `LISTEN`. The migration role needs access to PostGIS or to `cube` and `earthdistance` on systems without PostGIS. Preinstall the extensions when the application role lacks creation privileges.

Expose one HTTPS origin. Allow streaming responses without buffering, with an idle timeout above the 15-second heartbeat. Set the readiness probe to `GET /api/health`. This checks database access. The [HTTP smoke test](../scripts/smoke.mjs) checks the queue and streaming path as well.

### Northflank template

[The template](../northflank.json) targets an existing project. Set `PROJECT_ID`, check the resource plans and run it manually. It defines a private PostgreSQL 17 add-on, one Dockerfile-based web service, and a restricted secret group. The group links `POSTGRES_URI` as `DATABASE_URL` and generates signing values for a fresh environment.

Configure the evaluation webhook key privately in the service's runtime secret group before evaluation. Retain the signing keys across redeployments. Both provisioning flags must be enabled for the public demo and automated checks. Disable them outside the exercise. Public demo sessions and the mock payment provider are intended for synthetic data.

### Optional Cloudflare Workers AI

The direct integration uses [IBM Granite 4.0 H Micro](https://developers.cloudflare.com/workers-ai/models/granite-4.0-h-micro/) for function calling. Set `CLOUDFLARE_ACCOUNT_ID` and `WORKERS_AI_TOKEN` privately on the API service using the [Workers AI REST API credentials](https://developers.cloudflare.com/workers-ai/get-started/rest-api/). Restrict the token to the intended account and Workers AI. Use a free account with the [published free allowance](https://developers.cloudflare.com/workers-ai/platform/pricing/) for a zero-cost demo. Restart the service after changing runtime configuration.

Run `EXPECT_REMOTE_AI=true npm run smoke` with the test client pointed at the configured service. This requires both support questions to report `workers-ai` and fails if either uses the fallback. The standard smoke test accepts either path.

The direct configuration takes precedence over a separate Worker. The [Workers AI adapter](../ai/worker.js) uses an `AI` binding, configured in [wrangler.toml](../ai/wrangler.toml). Provision a private `AI_ROUTER_TOKEN` on the worker, and configure the same token and the HTTPS worker URL on the NestJS service. The selected tool must be `get_order` or `explain_delay`. Local support remains available if the external call fails.

## Release checks

1. Open the app in a fresh private window. The role cards, `/docs`, `/docs-json` and `/api/health` must work without a hosting login.
2. With the target environment's mock webhook key configured privately, run `BASE_URL=https://<app-host> npm run smoke`. Use the origin without a trailing slash. The script creates an isolated test market and one synthetic delivery. It uses HTTP only.
3. Run `BASE_URL=https://<app-host> npm run test:browser` to exercise checkout, shared role tabs, the live order and final delivery in a fresh browser context.
4. Keep direct database tests, capacity tests and worker restart checks in a controlled test environment. The [CI workflow](../.github/workflows/ci.yml) runs the HTTP, integration and browser tests on PostgreSQL with PostGIS before building the container on pushes to main.
