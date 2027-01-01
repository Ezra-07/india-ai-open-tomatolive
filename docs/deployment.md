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
| `WEBHOOK_SECRET` | HMAC key shared by the mock provider and API. The setup script generates a local key. Use a separate key for each deployment. |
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

### Optional Azure Linux VM

The [Azure Compose overlay](../compose.azure.yaml) runs the existing application, worker and PostgreSQL on one Linux VM. [Caddy](../Caddyfile) terminates HTTPS, proxies the app and streaming API, and stores certificate state in a named volume. The database also uses persistent Docker storage. The VM is a single point of failure.

1. Choose a Linux x86-64 VM with a persistent OS disk, Docker Engine and Compose v2.24.4 or later. Check regional quotas and estimate compute, public IPv4, storage and bandwidth costs before provisioning.
2. Assign a [DNS name label to the VM's public IP](https://learn.microsoft.com/en-us/azure/virtual-machines/create-fqdn). Copy the full hostname from Azure. Route inbound TCP 80 and 443 to the VM for [automatic HTTPS](https://caddyserver.com/docs/automatic-https). Restrict administrative access to trusted sources.
3. Clone the repository and run `node scripts/setup.mjs` with Node.js 22.14 or later. Alternatively, generate the private environment file with the Docker command below. It writes as the current Linux user and preserves an existing file.

```sh
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/app" -w /app node:24-bookworm-slim node scripts/setup.mjs
```

4. In the VM's private `.env`, set `PUBLIC_HOST` to the Azure hostname without a scheme, port or path. Set `BASE_URL` to the same host with `https://`. Keep the database password, JWT signing key and mock webhook secret private and stable across restarts. The local defaults enable public provisioning. Set `ENABLE_EVAL=false` and `ENABLE_DEMO=false` outside isolated demo or test environments.
5. From the repository root, start the stack and verify the services.

```sh
docker compose -f compose.yaml -f compose.azure.yaml config --quiet
docker compose -f compose.yaml -f compose.azure.yaml up --build --wait
docker compose -f compose.yaml -f compose.azure.yaml ps
```

Only the proxy publishes host ports. The API and database communicate over the Compose network. The overlay sets `TRUST_SINGLE_PROXY=true` so public rate limits use the client IP supplied by Caddy. Leave this unset when the API accepts traffic directly. The worker has no inbound port. Caddy forwards SSE responses as they arrive. Its certificate may take a short time to become available after startup. Run the [external release checks](#release-checks) from a separate machine. Use the same Compose file pair for updates. Avoid removing the persistent volumes.

### Optional Cloudflare Workers AI

Support runs locally without credentials. To use [IBM Granite 4.0 H Micro](https://developers.cloudflare.com/workers-ai/models/granite-4.0-h-micro/) through the Workers AI REST API, create a [Workers AI token](https://developers.cloudflare.com/workers-ai/get-started/rest-api/) restricted to the target account with Workers AI Read and Edit permissions. Set `CLOUDFLARE_ACCOUNT_ID` and `WORKERS_AI_TOKEN` in the server's private environment. Recreate the web service so it picks up the values. For local Compose, run `docker compose up -d --no-deps --wait web`. For the Azure layout, include `-f compose.yaml -f compose.azure.yaml` before `up`.

Review the account’s [Workers AI plan and usage limits](https://developers.cloudflare.com/workers-ai/platform/pricing/) before enabling remote inference. When the quota is exhausted, support uses the local classifier. Each API response reports the selector that actually ran.

Run `EXPECT_REMOTE_AI=true npm run smoke` with the test client pointed at the configured service. This requires both support questions to report `workers-ai` and fails if either uses the fallback. The standard smoke test accepts either path.

The direct configuration takes precedence over a separate Worker. The [Workers AI adapter](../ai/worker.js) uses an `AI` binding, configured in [wrangler.toml](../ai/wrangler.toml). Provision a private `AI_ROUTER_TOKEN` on the worker, and configure the same token and the HTTPS worker URL on the NestJS service. The selected tool must be `get_order` or `explain_delay`. Local support remains available if the external call fails.

## Release checks

1. Verify `/docs`, `/docs-json` and `/api/health` on the target host. The following checks are for an isolated test deployment. The smoke test needs `ENABLE_EVAL=true` and the four-role browser test needs `ENABLE_DEMO=true`.
2. With the target environment's mock webhook key configured privately, run `BASE_URL=https://demo.example.com npm run smoke`. Replace the example origin with the target URL without a trailing slash. The script creates an isolated test market and one synthetic delivery. It uses HTTP only.
3. Run `BASE_URL=https://demo.example.com npm run test:browser` to exercise checkout, shared role tabs, the live order and final delivery in a fresh browser context.
4. Keep direct database tests, capacity tests and worker restart checks in a controlled test environment. The [CI workflow](../.github/workflows/ci.yml) runs the HTTP, integration and browser tests on PostgreSQL with PostGIS before building the container on pushes to main.
