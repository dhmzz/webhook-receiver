# wh.catch — Webhook Catcher & Inspector

**wh.catch** is a lightweight web app for capturing, inspecting, and debugging webhooks.

Open the app and you immediately get a unique URL to receive webhooks—no account or login required. Every incoming HTTP request is saved as raw bytes, shown in real time, and can be inspected, compared with previous requests, copied as a safe `cURL` command, or replayed to another URL.

## What It's For

When building or integrating with third-party services (payments, chat bots, CI/CD, etc.), it is often hard to see what payload they actually send. **wh.catch** gives you a quick, clean place to:

- Receive **any HTTP method** (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, etc.) and **any content type** (JSON, invalid JSON, form data, XML, plain text, or binary).
- Watch incoming requests arrive **live** in your browser via Server-Sent Events (SSE).
- Inspect the body, headers, query parameters, and raw HTTP view in one split-screen layout.
- Compare the current payload with the previous one (**Diff vs Prev**).
- Copy a ready-to-run **cURL** command with sensitive headers automatically hidden.
- **Replay** captured webhooks to another URL with built-in SSRF protection.
- Verify **HMAC signatures** (`sha256` or `sha1`, hex or base64) per session.
- Automatically clean up old events and inactive sessions using a background purge worker.

## How to Run

### Option 1: Run Locally

**Requirements:** Node.js 22 or newer.

1. Copy the example environment file and install dependencies:
   ```bash
   cp .env.example .env
   npm install
   ```

2. Start the API server (runs on `http://localhost:4000`):
   ```bash
   npm run dev:api
   ```

3. In a second terminal, start the web app (runs on `http://localhost:3000`):
   ```bash
   npm run dev:web
   ```

4. Open `http://localhost:3000` in your browser. Click **Simulate** to send a sample webhook, or send one yourself:
   ```bash
   curl -X POST "http://localhost:4000/in/<your-session-id>" \
     -H "Content-Type: application/json" \
     -d '{"event":"order.created","id":"ord_123"}'
   ```

### Option 2: Run with Docker Compose

Make sure Docker is installed and running, then run:

```bash
docker compose up --build
```

- Web UI: `http://localhost:3000`
- API & webhook endpoint: `http://localhost:4000`
- Database storage: saved automatically in the `webhook_data` Docker volume.

## Tech Stack

- **Backend (`apps/api`)**: Fastify 5, TypeScript, SQLite (`better-sqlite3` with WAL mode), Zod
- **Frontend (`apps/web`)**: Next.js 15 (App Router), React 19, Tailwind CSS 4
- **Tests**: Vitest

## Main Endpoints

| Endpoint | Purpose |
| --- | --- |
| `ALL /in/:sessionId` (and `/*`) | Receive and store incoming webhooks (`413` if body exceeds `MAX_BODY_BYTES`) |
| `POST /api/sessions` | Create a new session |
| `GET /api/sessions/:sessionId` | Get session config (never exposes plaintext secret key) |
| `PATCH /api/sessions/:sessionId` | Update or clear HMAC signature settings |
| `GET /api/sessions/:sessionId/events` | List events in a session (supports `limit`, `offset`, and search `q`) |
| `GET /api/events/:eventId` | Get full details of a single event |
| `GET /api/sessions/:sessionId/stream` | Live event stream (SSE) |
| `DELETE /api/sessions/:sessionId/events` | Clear all events in a session |
| `DELETE /api/events/:eventId` | Delete a single event |
| `POST /api/events/:eventId/replay` | Replay an event to a target `http://` or `https://` URL |
| `GET /health` | Health check |

## Configuration

Edit `.env` (copied from `.env.example`) to customize the app:

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` / `HOST` | `4000` / `0.0.0.0` | Address and port for the API |
| `CORS_ORIGIN` | `http://localhost:3000` | Allowed browser origin for the web UI |
| `PUBLIC_BASE_URL` | `http://localhost:4000` | Base URL shown for your webhook endpoint |
| `SQLITE_PATH` | `./data/webhook.sqlite` | Path to the SQLite database file |
| `RETENTION_HOURS` | `24` | How long events are kept before auto-purge |
| `INACTIVE_SESSION_HOURS` | `168` | How long inactive sessions are kept |
| `PURGE_INTERVAL_MINUTES` | `15` | How often auto-purge runs |
| `MAX_BODY_BYTES` | `1048576` | Max incoming payload size (1 MB) |
| `REPLAY_TIMEOUT_MS` | `8000` | Timeout for replay requests |
| `ALLOW_PRIVATE_REPLAY` | `false` | Set `true` to allow replaying to local/private IPs |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS` | `0` / `60000` | Optional rate limit (`0` disables it) |
| `NEXT_PUBLIC_API_BASE` | `http://localhost:4000` | API URL used by the web UI |

## Security Notes

- **Header redaction**: `authorization`, `cookie`, `set-cookie`, `x-api-key`, and `proxy-authorization` are hidden in API responses, SSE events, and copied `cURL` commands. Original headers are still stored in SQLite so **Replay** can forward them when enabled.
- **SSRF protection**: Replay only allows `http:`/`https:`, blocks localhost and private/internal IPs by default, pins the resolved IP, disables automatic redirects, and limits response snippets to 64 KB.
- **HMAC verification**: Signatures are checked against the exact raw request body using `timingSafeEqual`. Secret keys are never sent back by the API.
- **Safe rendering**: All incoming webhook data is rendered as escaped text to prevent XSS.

## Useful Commands

```bash
npm test         # Run unit and integration tests
npm run typecheck # Check TypeScript types
npm run build    # Build both API and web apps for production
```
