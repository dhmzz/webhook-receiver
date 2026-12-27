# Webhook Catcher & Inspector — Specification

Status: `ready-for-agent` (draft final hasil sintesis dari [webhook_catcher_inspector_spec.md](webhook_catcher_inspector_spec.md) dan sesi `/grill-me`).  
Dokumen referensi awal tetap disimpan utuh sebagai arsip: [Webhook Inspector Specification.md](Webhook%20Inspector%20Specification.md) dan [webhook_catcher_inspector_spec.md](webhook_catcher_inspector_spec.md).

---

## Problem Statement

Developer dan engineer yang mengintegrasikan webhook sering kesulitan saat debugging payload dari layanan pihak ketiga karena:
- Endpoint lokal tidak mudah menerima dan menyimpan payload mentah (*raw bytes*) secara utuh, terutama payload non-JSON (form-urlencoded, multipart, XML, plain text, binary) atau JSON tidak valid.
- Sulit melihat perubahan antar event webhook secara real-time tanpa refresh manual atau kehilangan konteks header dan metadata request.
- Verifikasi signature HMAC, penyalinan perintah cURL, perbandingan payload (*diff*), dan *replay* ke target lain sering membutuhkan skrip ad-hoc yang tidak aman (risiko SSRF, kebocoran header sensitif, atau XSS dari payload tidak tepercaya).
- Alat debugging lokal sering menumpuk data lama tanpa pembersihan otomatis (*retention/purge*) sehingga database membengkak dan kotor.

## Solution

**Webhook Catcher & Inspector** adalah aplikasi web fullstack (*raw-first*, *zero UI clutter*, siap portofolio) yang menyediakan URL unik berbasis `sessionId` acak (tanpa login) untuk menangkap setiap HTTP request secara utuh ke SQLite WAL, menampilkannya real-time via Server-Sent Events (SSE) dalam *Master-Detail Split View* `100vh`, memverifikasi HMAC secara *timing-safe*, menginspeksi dan membandingkan payload (*Diff vs Prev*), menyalin perintah cURL yang aman, me-*replay* request dengan proteksi SSRF ketat, serta membersihkan data lama secara otomatis lewat *in-process TTL purge worker*.

## User Stories

1. As a developer, I want to open the web app and immediately get an active webhook session URL without creating an account or logging in, so that I can start testing webhooks in seconds.
2. As a developer, I want my active session ID persisted in the URL query parameter (`?s=sess_...`) with a `localStorage` fallback, so that reloading the page or sharing the link keeps me in the same session.
3. As a developer, I want to copy the full webhook ingestion URL with one click from the topbar, so that I can paste it directly into a third-party provider dashboard.
4. As a developer, I want to trigger a sample webhook using a `Simulate` button enabled by default in the topbar, so that I can verify the live feed and inspector immediately without an external sender.
5. As an external webhook provider, I want to send any HTTP method to the session ingestion endpoint (including nested sub-paths and query parameters) and receive a fast `200 OK` response with an `eventId`, so that deliveries succeed reliably.
6. As an external webhook provider, I want the receiver to accept any `Content-Type` (JSON, form-urlencoded, multipart, XML, plain text, binary) and store the exact raw bytes intact, so that no delivery is rejected solely because its body is not valid JSON.
7. As an external webhook provider, I want the ingestion endpoint to auto-create the session record if the `sessionId` does not yet exist, so that requests sent to a copied URL never fail with `404`.
8. As an operator, I want ingestion requests exceeding `MAX_BODY_BYTES` (default 1 MB) to be rejected with `413 Payload Too Large`, so that oversized payloads cannot exhaust memory or disk.
9. As a developer, I want new webhook events to appear in the left event feed in real time over SSE without refreshing the browser, so that I can debug live integrations effortlessly.
10. As a developer, I want to see a clear SSE connection status indicator in the topbar and footer, with automatic heartbeat pings keeping the stream alive behind proxies, so that I know whether live updates are active.
11. As a developer, I want the event feed and SSE stream to carry lightweight metadata and a short preview only, while clicking an event fetches its full headers and body from a dedicated detail endpoint, so that large 1 MB payloads do not slow down browsing or exhaust browser memory.
12. As a developer, I want to search captured events in the current session by HTTP method, path, or text body content, so that I can quickly locate a specific delivery.
13. As a developer, I want to inspect each event across dedicated `Body`, `Headers`, `Raw`, and `Diff vs Prev` tabs inside a clutter-free `100vh` split view, so that I can understand every detail without scrolling the whole page.
14. As a developer, I want the `Body` viewer to adapt automatically to the payload (pretty/tree view for valid JSON with raw fallback for invalid JSON, key-value table for form-urlencoded, monospace text for `text/*` and XML, byte size plus base64 representation for binary), so that every payload type is readable.
15. As a developer, I want sensitive headers (`authorization`, `cookie`, `set-cookie`, `x-api-key`, `proxy-authorization`) to be redacted by default in API responses, SSE payloads, and `Copy cURL` output, so that secrets are not accidentally leaked on screen or when sharing screenshots.
16. As a developer, I want raw headers stored intact in SQLite so that when I replay a webhook with `forwardHeaders` enabled, the target still receives the original authentication and custom headers.
17. As a developer, I want to compare the selected event against the immediately older event in the same session using a unified line diff (pretty-printed JSON when valid, otherwise raw text), with a clear empty state for the oldest event or binary payloads, so that I can spot payload regressions quickly.
18. As a developer, I want to copy a ready-to-run `cURL` command for the selected event (with sensitive headers redacted), so that I can reproduce the request from my terminal safely.
19. As a developer, I want to replay a captured event to a target HTTP/HTTPS URL via a replay modal (with `forwardHeaders` defaulting to enabled and toggleable off), sending strictly to the entered `targetUrl` without auto-appending original query parameters and omitting the body for `GET`/`HEAD`, so that I can re-test handlers on demand.
20. As a developer, I want replay responses to return target status code, latency in milliseconds, response headers, and a truncated response body snippet (capped at 64 KB), so that I can verify downstream behavior without risking memory spikes.
21. As a security-conscious operator, I want the replay endpoint to enforce strict SSRF protection by allowing only `http:`/`https:`, blocking local/metadata hostnames, resolving DNS and blocking loopback, RFC1918, link-local, `0.0.0.0/8`, and IPv6/IPv4-mapped equivalents (unless `ALLOW_PRIVATE_REPLAY=true`), disabling automatic redirects, pinning the resolved IP to prevent DNS rebinding, and stripping hop-by-hop headers, so that replay cannot be abused to probe internal networks.
22. As a developer, I want to configure optional HMAC verification (`secretKey`, `signatureHeader`, `signatureAlgo`: `sha256` or `sha1`) per session in a settings drawer, and clear the secret by submitting an empty/`null` value, so that I can validate provider signatures.
23. As a developer, I want HMAC verification to run at ingest time against the exact raw body buffer using timing-safe comparison, supporting both hex and base64 digests with optional `sha256=` or `sha1=` prefixes, and storing the result as valid (`1`), invalid (`0`), or unconfigured (`NULL`), so that signature checks are accurate and resistant to timing attacks.
24. As a security-conscious developer, I want the session configuration endpoint to never return the stored plaintext `secretKey` (only `hasSecretKey`, `signatureHeader`, and `signatureAlgo`), so that configured secrets cannot be read back through the API.
25. As a developer, I want to delete an individual event or clear all events in the current session, so that I can reset my workspace cleanly between test runs.
26. As an operator, I want an in-process background purge worker to run on startup and on a recurring interval (`PURGE_INTERVAL_MINUTES`), deleting events older than `RETENTION_HOURS` and inactive sessions older than `INACTIVE_SESSION_HOURS`, checkpointing SQLite WAL passively when rows are deleted, logging structured purge stats, and emitting an `events.purged` SSE event to active subscribers, so that storage stays bounded and UI stays consistent.
27. As an operator, I want optional environment-configurable rate limiting covering ingestion and replay endpoints, so that a public portfolio deployment is protected from accidental floods or abuse.
28. As an operator, I want untrusted payload, header, and diff strings rendered strictly as escaped text (never raw HTML injection), so that malicious webhook bodies cannot execute XSS in the inspector UI.
29. As an operator, I want graceful shutdown handling on `SIGTERM` and `SIGINT` that stops the purge timer, closes SSE connections, and closes SQLite cleanly, so that container restarts do not corrupt data.
30. As a user, I want a disciplined, minimal UI without hero banners, marketing copy, KPI/stat cards, decorative pills/badges on standard metadata (`POST`, `JSON`, `200`), or emojis, with a footer showing retention TTL, event count, and worker/SSE status, so that the tool feels sharp and engineered.

## Implementation Decisions

### Monorepo & Stack
- Monorepo dikelola dengan **npm workspaces** berisi dua aplikasi: layanan backend (**Fastify** + TypeScript + `better-sqlite3` + `zod` + `tsx`) dan aplikasi web (**Next.js App Router** + TypeScript + Tailwind CSS).
- Tidak ada login/autentikasi di v1; akses memakai `sessionId` acak yang sulit ditebak, dilengkapi opsi rate limiting berbasis environment variable.
- Frontend berkomunikasi langsung ke backend menggunakan `NEXT_PUBLIC_API_BASE` dengan `CORS_ORIGIN` yang dikonfigurasi di API.

### Modul Backend & Tanggung Jawab
- **Server bootstrap**: menginisialisasi Fastify, CORS, raw body parser (`parseAs: 'buffer'` untuk semua `Content-Type`), batas `MAX_BODY_BYTES`, optional rate limiter, endpoint `GET /health` ringan, pendaftaran route, start purge worker, serta graceful shutdown (`SIGTERM`/`SIGINT`).
- **Database & migrasi idempoten**: inisialisasi `better-sqlite3` dengan pragma `journal_mode = WAL`, `synchronous = NORMAL`, `foreign_keys = ON`, dan `busy_timeout = 5000`.
- **Purge worker**: berjalan saat startup dan setiap `PURGE_INTERVAL_MINUTES` menit (`timer.unref()`). Menghapus event lebih tua dari `RETENTION_HOURS` dan session dengan `last_active_at` lebih tua dari `INACTIVE_SESSION_HOURS`. Jika ada baris terhapus, jalankan `PRAGMA wal_checkpoint(PASSIVE)`, tulis log terstruktur `[PURGE] deletedEvents=... deletedSessions=... durationMs=...`, dan kirim event SSE `events.purged` ke subscriber aktif dari session yang terdampak.
- **SSE hub**: mengelola daftar koneksi `text/event-stream` per `sessionId`, mengirim komentar heartbeat `: ping` tiap 25 detik, menyiarkan `webhook.received` (ringkas + header sudah di-redact) dan `events.purged`, serta membersihkan koneksi saat client disconnect atau server shutdown.
- **Crypto & redaction**:
  - Verifikasi HMAC dilakukan **hanya saat ingest** atas buffer `raw_body`. Mendukung algoritma `sha256` dan `sha1`, format digest hex maupun base64, serta prefix opsional `sha256=` atau `sha1=`. Perbandingan memakai `timingSafeEqual` dengan hasil `1` (valid), `0` (invalid), atau `NULL` (tidak dikonfigurasi).
  - Redaction header sensitif (`authorization`, `cookie`, `set-cookie`, `x-api-key`, `proxy-authorization`) diterapkan secara default pada serialisasi API, payload SSE, dan output `Copy cURL`. Nilai header asli tetap tersimpan utuh di SQLite agar Replay dapat meneruskannya bila `forwardHeaders` aktif.
- **SSRF guard & Replay**:
  - Hanya izinkan skema `http:` dan `https:`.
  - Tolak hostname `localhost`, `*.localhost`, `*.local`, `metadata.google.internal`.
  - Resolve DNS dan blokir IPv4/IPv6 loopback (`127.0.0.0/8`, `::1`), RFC1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local / cloud metadata (`169.254.0.0/16`, `fe80::/10`), `0.0.0.0/8`, serta representasi IPv4-mapped IPv6 terkait — kecuali `ALLOW_PRIVATE_REPLAY=true`.
  - Nonaktifkan redirect otomatis (`redirect: 'manual'`), pin resolved IP pada koneksi keluar untuk mencegah DNS rebinding, strip hop-by-hop headers (`host`, `content-length`, `connection`, `transfer-encoding`), terapkan timeout `REPLAY_TIMEOUT_MS`, dan batasi cuplikan response target maksimal `64 KB`.
  - Request replay dikirim strictly ke `targetUrl` tanpa menempelkan query string asli secara otomatis, dan tidak mengirim body untuk metode `GET`/`HEAD`.

### Skema Database SQLite

| Tabel | Kolom Utama | Catatan |
| --- | --- | --- |
| `sessions` | `id` (PK), `secret_key` (nullable), `signature_header` (nullable), `signature_algo` (default `'sha256'`), `created_at`, `last_active_at` | `secret_key` disimpan langsung di SQLite lokal dan tidak pernah dikembalikan API. Index pada `last_active_at`. |
| `webhook_events` | `id` (PK), `session_id` (FK -> `sessions.id` `ON DELETE CASCADE`), `method`, `path`, `query_json`, `headers_json`, `content_type`, `raw_body` (`BLOB`), `size_bytes`, `signature_valid` (`NULL`/`1`/`0`), `source_ip`, `created_at` | Index pada `(session_id, created_at DESC)` dan `created_at`. |

### Kontrak API

- **`ALL /in/:sessionId` dan `ALL /in/:sessionId/*`**: menerima semua `Content-Type` sebagai `Buffer` mentah; tolak `413` jika melebihi `MAX_BODY_BYTES`; auto-create session (`INSERT OR IGNORE`) jika belum ada; hitung HMAC jika session punya `secret_key` & `signature_header`; simpan event; perbarui `sessions.last_active_at`; siarkan `webhook.received` (ringkas, header redacted) via SSE; balas cepat `200 OK` dengan `received: true` dan `eventId`.
- **`POST /api/sessions`**: body opsional (`secretKey`, `signatureHeader`, `signatureAlgo`: `'sha256' | 'sha1'`); balas `201 Created` dengan `id` dan `webhookUrl`.
- **`GET /api/sessions/:sessionId`**: kembalikan konfigurasi session tanpa `secretKey` plaintext (hanya `hasSecretKey`, `signatureHeader`, `signatureAlgo`).
- **`PATCH /api/sessions/:sessionId`**: perbarui `secretKey`, `signatureHeader`, `signatureAlgo`. Jika `secretKey` kosong atau `null`, hapus konfigurasi secret pada session.
- **`GET /api/sessions/:sessionId/events`**: query `limit` (default `100`, max `500`), `q` (filter SQLite `LIKE` pada `method`, `path`, `CAST(raw_body AS TEXT)` tanpa FTS5), serta pagination cursor/offset sederhana. Mengembalikan metadata ringkas + preview pendek (bukan full `raw_body`).
- **`GET /api/events/:eventId`**: mengembalikan detail penuh satu event dengan header yang sudah di-redact, query params, metadata, `bodyEncoding` (`'utf8' | 'base64'`), dan `body`.
- **`GET /api/sessions/:sessionId/stream`**: SSE per session dengan header `text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive`, heartbeat `: ping` tiap 25 detik, event `webhook.received` dan `events.purged`.
- **`DELETE /api/sessions/:sessionId/events`**: hapus semua event milik session; balas `200 OK` dengan `deleted` count.
- **`DELETE /api/events/:eventId`**: hapus satu event; balas `200 OK` dengan `deleted: true`.
- **`POST /api/events/:eventId/replay`**: body `{ targetUrl, forwardHeaders?: boolean }` (default `true` di UI modal); validasi SSRF ketat; kirim dengan method & raw body asli (omit body pada `GET`/`HEAD`); kembalikan status, latency ms, subset response headers, dan snippet response maksimal 64 KB.
- **`GET /health`**: endpoint operasional ringan untuk container healthcheck.

### Keputusan UI/UX & Interaksi
- Layout `100vh` Master-Detail Split View (`48px` topbar, `1fr` workspace split `320px` feed kiri + inspector kanan dengan scroll independen, `28px` footer status bar).
- Persistensi session di browser: baca `?s=sess_...` dari URL query terlebih dahulu, fallback ke `localStorage`, atau buat session baru lewat `POST /api/sessions` lalu perbarui URL & `localStorage`.
- Topbar memuat brand `wh.catch`, indikator titik status SSE, box URL webhook 1-klik copy, tombol `Simulate` (aktif secara default, mengirim contoh webhook ke session aktif), `Clear`, dan `Settings` (drawer untuk konfigurasi HMAC dan manajemen session).
- Inspector memiliki tab `Body`, `Headers`, `Raw`, dan `Diff vs Prev`:
  - `Body`: deteksi adaptif JSON (pretty/tree + fallback raw jika JSON invalid), `application/x-www-form-urlencoded` (tabel key-value), `text/*`/`xml` (monospace), binary (byte size + base64).
  - `Diff vs Prev`: unified line diff atas pretty-printed JSON (jika kedua event valid JSON) atau teks mentah terhadap event tepat sebelumnya (lebih lama) dalam session yang sama; tampilkan empty state untuk event paling lama atau payload binary.
  - Aksi: `Copy cURL` (header sensitif ter-redact), `Replay` (modal dengan `targetUrl` dan toggle `forwardHeaders` default `true`), `Delete`.
- Footer status bar menampilkan info TTL (`Auto-purge: <N>h`), jumlah event, dan status SSE/worker.
- Guardrail anti-clutter ketat: tanpa hero banner, marketing copy, KPI/stat cards di atas workspace, pill/badge dekoratif pada metadata standar (`POST`, `JSON`, `200`), maupun emoji di UI/navigasi.
- Seluruh konten tidak tepercaya (body, header, diff) wajib dirender sebagai teks ter-escape tanpa `dangerouslySetInnerHTML`/`innerHTML`.

### Konfigurasi Environment
Variabel yang didukung: `NODE_ENV`, `PORT` (`4000`), `HOST` (`0.0.0.0`), `CORS_ORIGIN`, `PUBLIC_BASE_URL`, `SQLITE_PATH`, `RETENTION_HOURS` (`24`), `INACTIVE_SESSION_HOURS` (`168`), `PURGE_INTERVAL_MINUTES` (`15`), `MAX_BODY_BYTES` (`1048576`), `REPLAY_TIMEOUT_MS` (`8000`), `ALLOW_PRIVATE_REPLAY` (`false`), opsional `RATE_LIMIT_MAX` & `RATE_LIMIT_WINDOW_MS`, serta `NEXT_PUBLIC_API_BASE` di sisi web.

## Testing Decisions

- **Prinsip pengujian**: uji perilaku eksternal (HTTP status, respons JSON, efek pada event list/detail, hasil HMAC, blokir SSRF, perilaku purge, dan header redaction) — bukan detail implementasi internal.
- **Test runner & prior art**: repo ini masih *greenfield* (belum ada test suite). Gunakan **Vitest**.
- **Seam pengujian utama (integration-first)**: satu seam tingkat tinggi melalui instance Fastify (`app.inject()`) dengan database SQLite sementara per suite dan mock HTTP target server lokal untuk pengujian replay (termasuk pengujian redirect `3xx` dan batas snippet `64 KB`). Cakupan integrasi meliputi:
  - Raw ingestion berbagai `Content-Type` (JSON valid, JSON rusak, form-urlencoded, binary), auto-create session, dan batas `413 Payload Too Large`.
  - Redaction header sensitif pada list, detail, dan payload SSE, sekaligus memastikan `Replay` dengan `forwardHeaders: true` tetap meneruskan header asli.
  - Kontrak `GET /api/sessions/:sessionId/events` (ringan, filter `q`, pagination) vs `GET /api/events/:eventId` (full body + `bodyEncoding`).
  - Verifikasi HMAC timing-safe (hex, base64, prefix `sha256=`/`sha1=`, valid/invalid/unconfigured, serta tidak mengekspos `secretKey` pada `GET` session).
  - Purge worker menghapus event/session kedaluwarsa dan memicu `events.purged` pada subscriber SSE aktif.
  - Rate limit saat env diaktifkan.
- **Unit test minimal (pure helper saja)**: hanya untuk logika deterministik kecil yang mudah diverifikasi terpisah — pencocokan CIDR/IP & hostname SSRF guard (termasuk IPv4-mapped IPv6), formatter `Copy cURL`, dan utilitas unified `diff`.

## Out of Scope

- Login, akun pengguna, autentikasi multi-user, atau enkripsi at-rest untuk `secret_key` (KMS/`SESSION_ENCRYPTION_KEY`).
- Endpoint download raw bytes (`GET /api/events/:eventId/raw`).
- Skema signature timestamped khusus provider (misalnya format Stripe `t=...,v1=...`).
- Penghitungan ulang `signature_valid` atas event lama ketika konfigurasi HMAC di-update lewat `PATCH`.
- SQLite FTS5 untuk full-text search payload.
- Custom HTTP response per session (status code, headers, body, delay) dan persistent webhook forwarding rules.
- Pemilih manual dua event sembarang untuk diff (cukup `Diff vs Prev` di v1).
- Tombol reveal header sensitif mentah di UI inspector (tetap redacted di UI/API/SSE/cURL pada v1).

## Further Notes

### Urutan Implementasi (Milestones) & Acceptance Criteria

1. **Milestone 1 — Monorepo Scaffold, DB & Raw Ingestion:** workspace `npm` terstruktur, SQLite WAL & skema idempoten aktif, `ALL /in/:sessionId` & `ALL /in/:sessionId/*` menyimpan raw body JSON maupun non-JSON (batas `413`), auto-create session, dan balas `200 OK`.
2. **Milestone 2 — Auto-Purge Worker & Graceful Shutdown:** event lebih tua dari `RETENTION_HOURS` dan session tidak aktif terhapus otomatis pada startup/interval, log terstruktur tercatat, passive WAL checkpoint berjalan bila ada penghapusan, dan `SIGTERM`/`SIGINT` menutup resource dengan bersih.
3. **Milestone 3 — Session API, Lightweight Feed, Detail & SSE:** `POST`/`GET`/`PATCH` session, `GET` list event ringan (dengan filter `q` dan pagination), `GET` detail event penuh (`bodyEncoding`), `DELETE` satuan/semua, SSE real-time (`webhook.received`, `events.purged`, heartbeat `: ping`).
4. **Milestone 4 — Security, Redaction, HMAC & Replay:** HMAC timing-safe (hex/base64 + prefix), header redaction pada API/SSE/cURL sambil mempertahankan raw headers di DB, SSRF guard ketat (`redirect: 'manual'`, IP pinning, blocklist IPv4/IPv6/mapped, hop-by-hop strip, cap `64 KB`), dan opsional rate limit berbasis env.
5. **Milestone 5 — Minimalist UI, Docker & Automated Tests:** *Master-Detail Split View* `100vh` sesuai anti-clutter guardrail, persistensi `?s=` + `localStorage`, tombol `Simulate`, `BodyViewer` adaptif, `Diff vs Prev` unified diff, `Copy cURL`, `ReplayModal`, `SettingsDrawer`, `docker-compose.yml` (volume SQLite persisten), serta seluruh Vitest integration & pure helper test lulus.

### Catatan Deployment & Issue Tracker
- Deployment memakai Docker Compose dua service (`api` dengan named volume untuk SQLite persisten, dan `web` yang mengarah ke `NEXT_PUBLIC_API_BASE`).
- Repo belum diinisialisasi sebagai Git repository maupun dihubungkan ke issue tracker. Spesifikasi ini disimpan di [SPEC.md](SPEC.md) dan siap dipublikasikan ke GitHub Issues (label `ready-for-agent`) setelah repo & tracker disiapkan.
