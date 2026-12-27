# wh.catch — Webhook Catcher & Inspector

A minimal, raw-first webhook catcher and inspector built as an npm workspaces monorepo (`apps/api` + `apps/web`). Open the app to receive a unique session URL immediately—no login required—capture any HTTP method and `Content-Type` as raw bytes in SQLite WAL, watch events arrive in real time over SSE, diff payloads against the previous delivery, copy redacted cURL commands, and replay requests through a strict SSRF guard.

## Quick Start

### Local Development (npm workspaces)

Requires Node.js >= 22.

```bash
cp .env.example .env
npm install

# Terminal 1 — Fastify API (http://localhost:4000)
npm run dev:api

# Terminal 2 — Next.js Web UI (http://localhost:3000)
npm run dev:web
```

Open `http://localhost:3000` and click **Simulate** or send a request directly:

```bash
curl -X POST "http://localhost:4000/in/<sessionId>" \
  -H "Content-Type: application/json" \
  -d '{"event":"order.created","id":"ord_123"}'
```

### Docker Compose

```bash
docker compose up --build
```

- Web UI: `http://localhost:3000`
- API & Ingestion: `http://localhost:4000`
- SQLite database is persisted in the named volume `webhook_data:/app/data`.

## Architecture

| Workspace | Stack | Responsibility |
| --- | --- | --- |
| `apps/api` | Fastify 5, TypeScript, `better-sqlite3`, `zod` | Raw-byte ingestion (`ALL /in/:sessionId`), SQLite WAL storage, TTL purge worker, SSE hub, HMAC verification, header redaction, SSRF-safe replay, optional rate limiting |
| `apps/web` | Next.js 15 (App Router), React 19, Tailwind CSS 4 | `100vh` master-detail split view, `?s=` + `localStorage` session persistence, adaptive `BodyViewer`, `DiffViewer` (`Diff vs Prev`), `Copy cURL`, `ReplayModal`, `SettingsDrawer` |

### Key Endpoints

- `ALL /in/:sessionId` and `ALL /in/:sessionId/*` — Raw-first webhook ingestion (`413` above `MAX_BODY_BYTES`, auto-creates missing session)
- `POST /api/sessions`, `GET /api/sessions/:sessionId`, `PATCH /api/sessions/:sessionId` — Session & HMAC configuration (never returns plaintext `secretKey`)
- `GET /api/sessions/:sessionId/events?limit=100&offset=0&q=...` — Lightweight metadata feed with search filtering
- `GET /api/events/:eventId` — Full event detail (`headers` redacted, `bodyEncoding`: `utf8` | `base64`)
- `GET /api/sessions/:sessionId/stream` — SSE stream (`webhook.received`, `events.purged`, `: ping` heartbeat)
- `DELETE /api/sessions/:sessionId/events`, `DELETE /api/events/:eventId` — Bulk clear or single event deletion
- `POST /api/events/:eventId/replay` — SSRF-guarded replay (`targetUrl`, `forwardHeaders`)
- `GET /health` — Healthcheck endpoint

## Security Guardrails

- **Raw-first ingestion:** Accepts every `Content-Type` as a raw `Buffer`; never rejects invalid JSON or non-JSON payloads. Enforces `MAX_BODY_BYTES` (`413 Payload Too Large`).
- **Header redaction:** Raw headers are persisted intact in SQLite so `Replay` can forward them when `forwardHeaders` is enabled. `authorization`, `cookie`, `set-cookie`, `x-api-key`, and `proxy-authorization` are redacted in API responses, SSE payloads, and generated cURL commands.
- **HMAC verification:** Computed at ingest time over the raw body buffer using `timingSafeEqual` (`sha256` / `sha1`, hex or base64, optional `sha256=`/`sha1=` prefix). Plaintext `secret_key` is never returned by the API.
- **SSRF protection (Replay):** Allows only `http:`/`https:`, blocks `localhost`, `*.localhost`, `*.local`, `metadata.google.internal`, and private/loopback/link-local/`0.0.0.0`/IPv6/IPv4-mapped resolved IPs unless `ALLOW_PRIVATE_REPLAY=true`. Pins the resolved IP to prevent DNS rebinding, sets `redirect: 'manual'`, strips hop-by-hop headers, enforces `REPLAY_TIMEOUT_MS`, and caps response snippets at 64 KB.
- **XSS prevention:** Untrusted payloads, headers, and diffs are rendered strictly as escaped React text nodes without `dangerouslySetInnerHTML` or `innerHTML`.
- **Retention:** Background purge worker deletes events older than `RETENTION_HOURS` and inactive sessions older than `INACTIVE_SESSION_HOURS`, runs passive WAL checkpointing when rows are removed, and broadcasts `events.purged` to active SSE subscribers.

## Configuration

Copy `.env.example` to `.env` and adjust as needed:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` / `HOST` | `4000` / `0.0.0.0` | API bind address |
| `CORS_ORIGIN` | `http://localhost:3000` | Allowed browser origin |
| `PUBLIC_BASE_URL` | `http://localhost:4000` | Base URL returned in `webhookUrl` |
| `SQLITE_PATH` | `./data/webhook.sqlite` | SQLite database file path |
| `RETENTION_HOURS` | `24` | Event TTL before purge |
| `INACTIVE_SESSION_HOURS` | `168` | Inactive session TTL before purge |
| `PURGE_INTERVAL_MINUTES` | `15` | Purge worker interval |
| `MAX_BODY_BYTES` | `1048576` | Max raw request body size (1 MB) |
| `REPLAY_TIMEOUT_MS` | `8000` | Replay outbound request timeout |
| `ALLOW_PRIVATE_REPLAY` | `false` | Allow replaying to private/loopback IPs |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS` | `0` / `60000` | Optional rate limiting (`0` disables) |
| `NEXT_PUBLIC_API_BASE` | `http://localhost:4000` | API base URL baked into the web UI |

## Verification & Scripts

```bash
npm test              # Vitest integration & pure helper unit tests
npm run typecheck     # TypeScript checks for @wh/api and @wh/web
npm run build         # Production builds for @wh/api and @wh/web
```
