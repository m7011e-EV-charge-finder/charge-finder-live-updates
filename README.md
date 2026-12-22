# Charge Finder — Live Updates Microservice

Node.js / Express 5 microservice that consumes **NOBIL Real-time** WebSocket availability deltas, aggregates per-station EVSE counts, caches summaries in **Redis** (`live:station:<nobilId>`), and fans out updates over **Redis Pub/Sub** and **Server-Sent Events (SSE)**.

## API Documentation

- **OpenAPI 3.0 Spec:** [`openapi.yaml`](./openapi.yaml)
- **AsyncAPI 3.0 Spec:** [`asyncapi.yaml`](./asyncapi.yaml)
- **Live Swagger UI:** https://group-12-m7011e-ltu.se/api/live/docs (local: `http://localhost:3002/api/live/docs`)
- **Raw OpenAPI JSON:** https://group-12-m7011e-ltu.se/api/live/openapi.json

### Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/health` | Health check including `upstreamConnected` and `activeClients` (`200`) |
| `GET` | `/api/live/openapi.json` | Raw OpenAPI 3.0 JSON specification (`200`) |
| `GET` | `/api/live/docs` | Swagger UI |
| `GET` | `/api/live/availability` | Batch lookup for 1–100 comma-separated NOBIL IDs via `?ids=...` (`200`, `400`) |
| `GET` | `/api/live/availability/:id` | Single-station lookup (`200`, `400`, `404`) |
| `GET` | `/api/live/stream` | SSE stream (`connected` event, optional `?ids=` filter, 25s heartbeats, `availability` events) |

## Architecture & Resilience

- **Upstream Consumer (`src/services/nobilStream.js`):** Fetches a short-lived `wss://` token with `NOBIL_REALTIME_API_KEY`, maintains WebSocket ping/pong health (30s interval), and reconnects with exponential backoff + jitter. Supports `MOCK_MODE=true` and disabling via `ENABLE_UPSTREAM_CONSUMER=false`.
- **Aggregation (`src/services/aggregator.js`):** Tracks per-EVSE statuses (`AVAILABLE`, `CHARGING`, `OUTOFORDER`/`INOPERATIVE`/`BLOCKED`, excluding `REMOVED`/`PLANNED` from `totalKnown`) and filters by `NOBIL_COUNTRY_PREFIX` (`SWE_` by default).
- **Redis Cache & Pub/Sub (`src/db/redis.js`):** Stores `live:station:<nobilId>` with TTL (`LIVE_CACHE_TTL`, default `86400s`) and publishes to `live:availability:updates`. Falls back gracefully to the in-memory aggregator and direct fan-out if Redis is unavailable.

## Environment Variables

- `PORT` (default `3002`)
- `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`, `LIVE_CACHE_TTL` (`86400`), `LIVE_REDIS_CHANNEL` (`live:availability:updates`)
- `NOBIL_REALTIME_TOKEN_URL`, `NOBIL_REALTIME_API_KEY`, `NOBIL_COUNTRY_PREFIX` (`SWE_`), `MOCK_MODE`, `ENABLE_UPSTREAM_CONSUMER`

## Coverage Report

Backend code coverage was done using automated testing and exceeded the minimum requirement of 50% code coverage for the backend microservices.

File             | % Stmts | % Branch | % Funcs | % Lines | Uncovered Line #s
-----------------|---------|----------|---------|---------|-------------------
All files        |   96.25 |    87.32 |   95.74 |     100 |
 src             |   98.33 |    95.45 |     100 |     100 |
  app.js         |    98.3 |     92.3 |     100 |     100 | 92,113
  config.js      |     100 |      100 |     100 |     100 |
 src/db          |   88.88 |    71.42 |   81.81 |     100 |
  redis.js       |   88.88 |    71.42 |   81.81 |     100 | 9-45
 src/services    |   97.53 |    85.71 |     100 |     100 |
  aggregator.js  |     100 |    86.11 |     100 |     100 | 24-26,54,79
  broadcaster.js |   96.87 |    94.11 |     100 |     100 | 33
  nobilStream.js |   96.38 |    80.64 |     100 |     100 | 49-62,98-118,120

## Local Development & Testing

```bash
npm ci
npm test                 # Vitest + V8 coverage (50% thresholds)
npm start                # Starts server on port 3002
node --env-file=.env src/server.js # Starts server on port 3002 with local .env file loaded where things like PORT and API key can be specified.
```
