import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp, type BuiltApp } from './app.js';
import type { WebhookEventRow, SessionRow } from './db.js';

describe('M1 — SQLite WAL & raw-first ingestion', () => {
  let tmpDir: string;
  let ctx: BuiltApp;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-m1-'));
    ctx = await buildApp({
      config: {
        sqlitePath: path.join(tmpDir, 'test.sqlite'),
        maxBodyBytes: 1024,
        nodeEnv: 'test',
      },
      logger: false,
    });
  });

  afterEach(async () => {
    await ctx.app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('initializes SQLite with WAL mode and foreign keys enabled', () => {
    const journal = ctx.db.pragma('journal_mode', { simple: true });
    const fk = ctx.db.pragma('foreign_keys', { simple: true });
    expect(journal).toBe('wal');
    expect(fk).toBe(1);
  });

  it('responds ok on GET /health', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      status: 'ok',
      retentionHours: 24,
      purgeWorker: 'active',
    });
  });

  it('accepts valid JSON, auto-creates session, and stores raw bytes intact', async () => {
    const payload = JSON.stringify({ event: 'payment.succeeded', amount: 4200 });
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/in/sess_alpha/stripe/hook?mode=test&attempt=2',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer super-secret',
      },
      payload,
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.received).toBe(true);
    expect(body.eventId).toMatch(/^evt_/);

    const session = ctx.db.prepare('SELECT * FROM sessions WHERE id = ?').get('sess_alpha') as SessionRow;
    expect(session).toBeTruthy();

    const row = ctx.db.prepare('SELECT * FROM webhook_events WHERE id = ?').get(body.eventId) as WebhookEventRow;
    expect(row.session_id).toBe('sess_alpha');
    expect(row.method).toBe('POST');
    expect(row.path).toBe('/in/sess_alpha/stripe/hook');
    expect(JSON.parse(row.query_json)).toEqual({ mode: 'test', attempt: '2' });
    // Raw headers stored intact in SQLite for Replay
    expect(JSON.parse(row.headers_json).authorization).toBe('Bearer super-secret');
    expect(row.raw_body.toString('utf8')).toBe(payload);
    expect(row.size_bytes).toBe(Buffer.byteLength(payload));
    expect(row.signature_valid).toBeNull();
  });

  it('never rejects malformed JSON, form-urlencoded, XML, or binary payloads', async () => {
    const cases = [
      { contentType: 'application/json', payload: Buffer.from('{broken json!!!', 'utf8'), method: 'POST' as const },
      { contentType: 'application/x-www-form-urlencoded', payload: Buffer.from('a=1&b=hello+world', 'utf8'), method: 'PUT' as const },
      { contentType: 'application/xml', payload: Buffer.from('<event><id>1</id></event>', 'utf8'), method: 'PATCH' as const },
      { contentType: 'application/octet-stream', payload: Buffer.from([0x00, 0xff, 0x10, 0xfe, 0x89]), method: 'POST' as const },
    ];

    for (const c of cases) {
      const res = await ctx.app.inject({
        method: c.method,
        url: '/in/sess_raw',
        headers: { 'content-type': c.contentType },
        payload: c.payload,
      });
      expect(res.statusCode).toBe(200);
      const { eventId } = res.json();
      const row = ctx.db.prepare('SELECT * FROM webhook_events WHERE id = ?').get(eventId) as WebhookEventRow;
      expect(row.method).toBe(c.method);
      expect(Buffer.compare(row.raw_body, c.payload)).toBe(0);
      expect(row.size_bytes).toBe(c.payload.byteLength);
    }
  });

  it('returns 413 Payload Too Large when raw body exceeds MAX_BODY_BYTES', async () => {
    const oversized = Buffer.alloc(1025, 'a');
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/in/sess_big',
      headers: { 'content-type': 'text/plain' },
      payload: oversized,
    });
    expect(res.statusCode).toBe(413);
  });

  it('captures GET requests with empty body cleanly', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/in/sess_get?ping=1' });
    expect(res.statusCode).toBe(200);
    const { eventId } = res.json();
    const row = ctx.db.prepare('SELECT * FROM webhook_events WHERE id = ?').get(eventId) as WebhookEventRow;
    expect(row.method).toBe('GET');
    expect(row.size_bytes).toBe(0);
    expect(row.raw_body.byteLength).toBe(0);
  });
});
