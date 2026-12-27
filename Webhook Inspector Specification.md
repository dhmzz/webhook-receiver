# Webhook Catcher & Inspector — Specification

Dokumen acuan awal untuk membangun **Webhook Catcher & Inspector** (fullstack kecil, *raw-first*, *zero UI clutter*, siap dipakai untuk portofolio *software engineer*).

## 1. Tujuan Produk & Filosofi

Aplikasi web untuk menangkap, menyimpan *raw payload*, menginspeksi, membandingkan (*diff*), me-*replay*, memverifikasi *signature*, dan membersihkan data secara otomatis secara *real-time*.

- **Kenapa ini kuat untuk portofolio:** Menunjukkan *reliability engineering*, *data hygiene* (SQLite WAL + *auto-purge*), keamanan (*SSRF protection*, *timing-safe HMAC*, *secret redaction*), dan disiplin UI/UX (*progressive disclosure*).
- **Prinsip data:** *Raw-first ingestion*. Jangan menolak payload hanya karena bukan JSON; simpan *raw bytes/string* utuh, lalu adaptasikan tampilan di inspector.
- **Prinsip UX:** *Master-Detail Split View* (`100vh`) dengan *anti-clutter guardrail* ketat (tanpa hero banner, tanpa *stat cards*, tanpa pill/badge dekoratif berlebihan, tanpa emoji di UI).

## 2. Arsitektur Sistem & Tech Stack

### Monorepo Layout
```text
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