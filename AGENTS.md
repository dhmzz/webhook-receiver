# AGENTS.md — Webhook Catcher & Inspector

Reference specification: `SPEC.md` (archive: `webhook_catcher_inspector_spec.md`).

## Monorepo & Commands
- Package manager: **npm workspaces** (`apps/api`, `apps/web`).
- Run tests: `npm test` (Vitest)
- Typecheck: `npm run typecheck`
- Build: `npm run build`

## Key Conventions & Guardrails
- **Raw-first ingestion:** Accept any `Content-Type` as a raw `Buffer` via Fastify `addContentTypeParser('*', { parseAs: 'buffer' }, ...)`. Never reject non-JSON payloads. Enforce `MAX_BODY_BYTES` -> `413`.
- **SQLite WAL:** Initialize `journal_mode = WAL`, `synchronous = NORMAL`, `foreign_keys = ON`, `busy_timeout = 5000`.
- **Header redaction:** Persist raw headers intact in SQLite so `Replay` can forward them when `forwardHeaders: true`. Always redact `authorization`, `cookie`, `set-cookie`, `x-api-key`, `proxy-authorization` in API responses, SSE payloads, and generated cURL commands.
- **HMAC verification:** Verify at ingest time only over raw body `Buffer` with `timingSafeEqual` (`sha256` / `sha1`, hex or base64, optional `sha256=`/`sha1=` prefix). Never return plaintext `secret_key` from the API.
- **SSRF guard (Replay):** Allow only `http:` / `https:`. Block `localhost`, `*.localhost`, `*.local`, `metadata.google.internal`, and resolved private/loopback/link-local/0.0.0.0/IPv6/IPv4-mapped IPs unless `ALLOW_PRIVATE_REPLAY=true`. Set `redirect: 'manual'`, pin resolved IP to prevent DNS rebinding, strip hop-by-hop headers, cap response snippet at 64 KB.
- **XSS & UI clutter guardrails:** Never use `dangerouslySetInnerHTML` or `innerHTML`. No hero banners, no KPI/stat cards, no decorative pills/badges on standard metadata (`POST`, `JSON`, `200`), no emojis in UI/navigation.
- **Testing:** Integration-first using Vitest + Fastify `app.inject()` + temporary SQLite DB + local mock HTTP server for replay. Pure helper unit tests only for SSRF matching, cURL formatting, and unified diff.
