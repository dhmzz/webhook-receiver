# Webhook Catcher & Inspector — Full Specification & Agent Guide

Dokumen spesifikasi lengkap dan panduan implementasi dari nomor 1 sampai 10 untuk membangun **Webhook Catcher & Inspector** (fullstack kecil, *raw-first*, *zero UI clutter*, siap dipakai sebagai portofolio *software engineer*).

---

## 1. Tujuan Produk & Filosofi

Aplikasi web untuk menangkap, menyimpan *raw payload*, menginspeksi, membandingkan (*diff*), me-*replay*, memverifikasi *signature*, dan membersihkan data secara otomatis secara *real-time*.

- **Kenapa ini kuat untuk portofolio:** Menunjukkan *reliability engineering*, *data hygiene* (SQLite WAL + *auto-purge*), keamanan (*SSRF protection*, *timing-safe HMAC*, *secret redaction*), dan disiplin UI/UX (*progressive disclosure*).
- **Prinsip data:** *Raw-first ingestion*. Jangan menolak payload hanya karena bukan JSON; simpan *raw bytes/string* utuh, lalu adaptasikan tampilan di inspector.
- **Prinsip UX:** *Master-Detail Split View* (`100vh`) dengan *anti-clutter guardrail* ketat (tanpa hero banner, tanpa *stat cards*, tanpa pill/badge dekoratif berlebihan, tanpa emoji di UI).

---

## 2. Arsitektur Sistem & Tech Stack

### Monorepo Layout
~~~text
webhook-catcher/
├── AGENTS.md
├── README.md
├── docker-compose.yml
├── .env.example
├── package.json
├── apps/
│   ├── api/
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── data/                # SQLite volume mount target (gitignored)
│   │   └── src/
│   │       ├── server.ts        # Fastify bootstrap & graceful shutdown
│   │       ├── db.ts            # SQLite init (WAL) & schema migration
│   │       ├── purge.ts         # In-process TTL purge worker
│   │       ├── sse.ts           # SSE connection hub per session
│   │       ├── crypto.ts        # HMAC verification & header redaction
│   │       ├── ssrf.ts          # Replay target URL & DNS/IP guard
│   │       └── routes/
│   │           ├── ingest.ts    # ALL /in/:sessionId
│   │           ├── sessions.ts  # CRUD session, events, clear, stream
│   │           └── replay.ts    # POST /api/events/:eventId/replay
│   └── web/
│       ├── package.json
│       ├── tsconfig.json
│       └── src/
│           ├── app/
│           │   ├── layout.tsx
│           │   └── page.tsx
│           ├── components/
│           │   ├── Topbar.tsx
│           │   ├── EventFeed.tsx
│           │   ├── Inspector.tsx
│           │   ├── BodyViewer.tsx
│           │   ├── DiffViewer.tsx
│           │   ├── ReplayModal.tsx
│           │   └── SettingsDrawer.tsx
│           └── lib/
│               ├── api.ts
│               ├── curl.ts
│               └── diff.ts
~~~

### Stack Pilihan
- **Backend (`apps/api`):** **Fastify** (TypeScript), `better-sqlite3`, `zod`, `tsx`.
- **Frontend (`apps/web`):** **Next.js (App Router)** atau **React + Vite** (TypeScript, Tailwind CSS).
- **Real-time:** **Server-Sent Events (SSE)** (`text/event-stream`) per `sessionId`.
- **Database:** Embedded **SQLite** dengan `PRAGMA journal_mode = WAL;`.

---

## 3. Environment Variables (`.env.example`)

~~~env
# Server
NODE_ENV=development
PORT=4000
HOST=0.0.0.0
CORS_ORIGIN=http://localhost:3000
PUBLIC_BASE_URL=http://localhost:4000

# SQLite & Retention
SQLITE_PATH=./data/webhook.sqlite
RETENTION_HOURS=24
INACTIVE_SESSION_HOURS=168
PURGE_INTERVAL_MINUTES=15

# Ingestion & Replay Limits
MAX_BODY_BYTES=1048576
REPLAY_TIMEOUT_MS=8000
ALLOW_PRIVATE_REPLAY=false
~~~

---

## 4. Database Schema & Migrations (`apps/api/src/db.ts`)

Saat startup, jalankan pragma dan DDL berikut secara idempoten:

~~~sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  secret_key TEXT,
  signature_header TEXT,
  signature_algo TEXT DEFAULT 'sha256',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_active_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  query_json TEXT NOT NULL,
  headers_json TEXT NOT NULL,
  content_type TEXT,
  raw_body BLOB NOT NULL,
  size_bytes INTEGER NOT NULL,
  signature_valid INTEGER, -- NULL | 1 | 0
  source_ip TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_events_session_created
  ON webhook_events(session_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_events_created_at
  ON webhook_events(created_at);

CREATE INDEX IF NOT EXISTS idx_sessions_last_active
  ON sessions(last_active_at);
~~~

---

## 5. Kontrak API Backend (Fastify)

### 5.1 Raw Body Ingestion Rule
- Daftarkan `addContentTypeParser('*', { parseAs: 'buffer' }, ...)` agar semua `Content-Type` (`application/json`, `application/x-www-form-urlencoded`, `multipart/form-data`, `text/*`, `application/xml`, `application/octet-stream`) masuk sebagai `Buffer` mentah.
- Enforce `MAX_BODY_BYTES`; kembalikan `413 Payload Too Large` jika melebihi batas.
- Jika `sessionId` belum ada di tabel `sessions`, buat otomatis (`INSERT OR IGNORE`) agar layanan luar tidak gagal `404` saat menembak URL yang sudah di-copy user.

### 5.2 Endpoints
1. **`ALL /in/:sessionId`** (dan wildcard `ALL /in/:sessionId/*` untuk menangkap sub-path)
   - Simpan `method`, `path`, `query_json`, `headers_json`, `content_type`, `raw_body`, `size_bytes`, `signature_valid`, `source_ip`.
   - Update `sessions.last_active_at = datetime('now')`.
   - Broadcast event `webhook.received` (dengan payload yang sudah di-redact header sensitifnya untuk UI) ke SSE subscriber `sessionId`.
   - Respons cepat: `200 OK` `{ "received": true, "eventId": "evt_..." }`.
2. **`POST /api/sessions`**
   - Body opsional: `{ "secretKey"?: string, "signatureHeader"?: string, "signatureAlgo"?: "sha256" | "sha1" }`.
   - Respons: `201 Created` `{ "id": "sess_...", "webhookUrl": "http://localhost:4000/in/sess_..." }`.
3. **`GET /api/sessions/:sessionId`**
   - Mengambil konfigurasi session (tanpa mengekspos `secretKey` plaintext; cukup `hasSecretKey: boolean`, `signatureHeader`, `signatureAlgo`).
4. **`PATCH /api/sessions/:sessionId`**
   - Update `secretKey`, `signatureHeader`, `signatureAlgo`.
5. **`GET /api/sessions/:sessionId/events`**
   - Query: `limit` (default `100`, max `500`), `q` (filter method/path/body).
   - Respons: `{ "items": [ ... ] }`.
6. **`GET /api/sessions/:sessionId/stream`**
   - SSE (`Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive`).
   - Kirim heartbeat komentar `: ping\n\n` tiap 25 detik agar koneksi tidak terputus proxy.
   - Kirim event `webhook.received` dan `events.purged`.
7. **`DELETE /api/sessions/:sessionId/events`**
   - Hapus semua event milik `sessionId`. Respons: `200 OK` `{ "deleted": <number> }`.
8. **`DELETE /api/events/:eventId`**
   - Hapus satu event. Respons: `200 OK` `{ "deleted": true }`.
9. **`POST /api/events/:eventId/replay`**
   - Body: `{ "targetUrl": string, "forwardHeaders"?: boolean }`.
   - Jalankan SSRF check sebelum fetch; kembalikan status, latency, dan cuplikan response target.

---

## 6. Background Worker: Auto-Purge (`apps/api/src/purge.ts`)

- Jalankan fungsi `runPurgeCycle(db, config)` saat startup dan via `setInterval` setiap `PURGE_INTERVAL_MINUTES` menit (`timer.unref()`).
- Logika penghapusan:
  - Hapus event dengan `created_at < datetime('now', '-' || ? || ' hours')` (`RETENTION_HOURS`).
  - Hapus session yang `last_active_at < datetime('now', '-' || ? || ' hours')` (`INACTIVE_SESSION_HOURS`).
- Jalankan `PRAGMA wal_checkpoint(PASSIVE);` sesekali jika ada baris terhapus.
- Catat log terstruktur: `[PURGE] deletedEvents=12 deletedSessions=1 durationMs=4`.
- Saat `SIGTERM` / `SIGINT`, `clearInterval(timer)`, tutup SSE client, lalu `db.close()`.

---

## 7. Keamanan, Redaction & Validasi

1. **SSRF Protection (`ssrf.ts`):**
   - Izinkan hanya skema `http:` dan `https:`.
   - Tolak hostname `localhost`, `*.localhost`, `*.local`, `metadata.google.internal`.
   - Resolve DNS (`dns.lookup`) dan blokir IPv4/IPv6 loopback (`127.0.0.0/8`, `::1`), RFC1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local/cloud metadata (`169.254.0.0/16`, `fe80::/10`), dan `0.0.0.0/8`, kecuali `ALLOW_PRIVATE_REPLAY=true`.
2. **HMAC Signature Verification (`crypto.ts`):**
   - Jika `secret_key` dan `signature_header` ada pada session, hitung HMAC atas `raw_body` Buffer.
   - Bandingkan dengan `crypto.timingSafeEqual` (support prefix `sha256=` atau `sha1=` bila ada).
   - Set `signature_valid` ke `1` (valid), `0` (invalid), atau `NULL` (tidak dikonfigurasi).
3. **Secret Redaction:**
   - Saat serialisasi export/share atau tampilan aman, mask header `authorization`, `cookie`, `set-cookie`, `x-api-key`, `proxy-authorization`.
4. **XSS Prevention:**
   - Jangan pernah menggunakan `dangerouslySetInnerHTML` atau `innerHTML` tanpa escaping untuk payload/headers/diff.

---

## 8. Spesifikasi UI/UX (`apps/web`)

- **Viewport:** `h-screen w-screen overflow-hidden grid grid-rows-[48px_1fr_28px]`.
- **Topbar:** Brand (`wh.catch`), indikator koneksi SSE (titik status), input/box URL webhook (1-klik copy), tombol `Simulate` (opsional di dev/demo), `Clear`, `Settings`.
- **Feed (Kiri, `320px`, scroll sendiri):** Search input tipis + daftar event (`METHOD`, waktu relatif, ukuran byte, cuplikan 1 baris).
- **Inspector (Kanan, scroll sendiri):**
  - Tab: `Body` | `Headers` | `Raw` | `Diff vs Prev`.
  - `BodyViewer`: deteksi `application/json` (tree/pretty + fallback raw jika invalid JSON), `application/x-www-form-urlencoded` (tabel key-value), `text/*`/`xml` (teks monospace), binary (ukuran byte + base64).
  - Aksi: `Copy cURL`, `Replay`, `Delete`.
- **Footer Status Bar:** Info TTL (`Auto-purge: 24h`), jumlah event, status worker/SSE.
- **Anti-Clutter Guardrail:**
  - Dilarang membuat hero banner, marketing copy, atau KPI/stat cards di atas workspace.
  - Dilarang membungkus metadata standar (`POST`, `JSON`, `200`) dengan pill/badge dekoratif.
  - Dilarang memakai emoji di UI/navigasi.

---

## 9. Deployment (`docker-compose.yml`)

~~~yaml
services:
  api:
    build:
      context: .
      dockerfile: apps/api/Dockerfile
    ports:
      - "4000:4000"
    environment:
      - PORT=4000
      - HOST=0.0.0.0
      - SQLITE_PATH=/app/data/webhook.sqlite
      - RETENTION_HOURS=24
      - PURGE_INTERVAL_MINUTES=15
      - ALLOW_PRIVATE_REPLAY=false
    volumes:
      - webhook_data:/app/data
    restart: unless-stopped

  web:
    build:
      context: .
      dockerfile: apps/web/Dockerfile
    ports:
      - "3000:3000"
    environment:
      - NEXT_PUBLIC_API_BASE=http://localhost:4000
    depends_on:
      - api
    restart: unless-stopped

volumes:
  webhook_data:
~~~

---

## 10. Urutan Implementasi & Acceptance Criteria

1. **Milestone 1 — DB & Ingestion:** SQLite WAL aktif, `ALL /in/:sessionId` menyimpan raw body non-JSON & JSON, mengembalikan `200 OK`.
2. **Milestone 2 — Purge Worker:** Event lebih tua dari `RETENTION_HOURS` terhapus otomatis dan tercatat di log.
3. **Milestone 3 — SSE & Query:** Event baru muncul di browser tanpa refresh; filter `q` dan `DELETE` bekerja.
4. **Milestone 4 — Security & Replay:** HMAC timing-safe check akurat; SSRF memblokir `127.0.0.1` & `169.254.169.254` saat `ALLOW_PRIVATE_REPLAY=false`.
5. **Milestone 5 — Minimalist UI & Tests:** Split view `100vh`, `BodyViewer` adaptif, `Diff vs Prev`, `Copy cURL`, serta test otomatis untuk ingestion, HMAC, SSRF, dan purge.