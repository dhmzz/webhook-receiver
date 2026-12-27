import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp, type BuiltApp } from './app.js';

describe('Full wired API integration', () => {
  let tmpDir: string;
  let ctx: BuiltApp;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-app-'));
    ctx = await buildApp({
      config: {
        sqlitePath: path.join(tmpDir, 'test.sqlite'),
        nodeEnv: 'test',
        corsOrigin: 'http://localhost:3000',
        retentionHours: 1,
        inactiveSessionHours: 24,
        purgeIntervalMinutes: 60,
        rateLimitMax: 2,
        rateLimitWindowMs: 60_000,
      },
      logger: false,
    });
  });

  afterEach(async () => {
    await ctx.app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('creates a session with HMAC secret, never returns plaintext secret, verifies ingest signatures, and redacts headers on detail', async () => {
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        secretKey: 'my-webhook-secret',
        signatureHeader: 'x-hub-signature-256',
        signatureAlgo: 'sha256',
      }),
    });
    expect(createRes.statusCode).toBe(201);
    const session = createRes.json();
    expect(session.hasSecretKey).toBe(true);
    expect(session).not.toHaveProperty('secretKey');
    expect(session).not.toHaveProperty('secret_key');

    const rawPayload = '{"type":"invoice.paid","total":123}';
    const validSig =
      'sha256=' +
      crypto.createHmac('sha256', 'my-webhook-secret').update(rawPayload).digest('hex');

    const okIngest = await ctx.app.inject({
      method: 'POST',
      url: `/in/${session.id}`,
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': validSig,
        authorization: 'Bearer top-secret',
        'x-api-key': 'sk_live_123',
      },
      payload: rawPayload,
    });
    expect(okIngest.statusCode).toBe(200);
    const { eventId: okId } = okIngest.json();

    const badIngest = await ctx.app.inject({
      method: 'POST',
      url: `/in/${session.id}`,
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': 'sha256=deadbeef',
      },
      payload: rawPayload,
    });
    expect(badIngest.statusCode).toBe(200);
    const { eventId: badId } = badIngest.json();

    const okDetail = await ctx.app.inject({ method: 'GET', url: `/api/events/${okId}` });
    expect(okDetail.statusCode).toBe(200);
    expect(okDetail.json().signatureValid).toBe(1);
    expect(okDetail.json().headers.authorization).toBe('[REDACTED]');
    expect(okDetail.json().headers['x-api-key']).toBe('[REDACTED]');

    const badDetail = await ctx.app.inject({ method: 'GET', url: `/api/events/${badId}` });
    expect(badDetail.statusCode).toBe(200);
    expect(badDetail.json().signatureValid).toBe(0);
  });

  it('enforces optional rate limit on ingestion endpoints while leaving non-limited endpoints open', async () => {
    const r1 = await ctx.app.inject({ method: 'POST', url: '/in/sess_rl', payload: '1' });
    const r2 = await ctx.app.inject({ method: 'POST', url: '/in/sess_rl', payload: '2' });
    const r3 = await ctx.app.inject({ method: 'POST', url: '/in/sess_rl', payload: '3' });
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    expect(r3.statusCode).toBe(429);

    const health = await ctx.app.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(200);
  });

  it('broadcasts webhook.received and events.purged over SSE and respects corsOrigin allowlist', async () => {
    const streamPromise = ctx.app.inject({
      method: 'GET',
      url: '/api/sessions/sess_sse_e2e/stream',
      headers: { origin: 'https://evil.example' },
      payloadAsStream: true,
    });

    await new Promise<void>((resolve) => {
      const wait = () => (ctx.sseHub.clientCount('sess_sse_e2e') === 1 ? resolve() : setTimeout(wait, 5));
      wait();
    });

    const ingestRes = await ctx.app.inject({
      method: 'POST',
      url: '/in/sess_sse_e2e',
      headers: { 'content-type': 'application/json', authorization: 'Bearer hidden' },
      payload: '{"ok":true}',
    });
    expect(ingestRes.statusCode).toBe(200);
    const { eventId } = ingestRes.json();

    // Age the event past retentionHours (1h) and trigger purge
    ctx.db
      .prepare(`UPDATE webhook_events SET created_at = datetime('now', '-2 hours') WHERE id = ?`)
      .run(eventId);
    const purgeResult = ctx.runPurgeNow();
    expect(purgeResult.deletedEvents).toBe(1);

    ctx.sseHub.closeAll();
    const res = await streamPromise;
    expect(res.headers['access-control-allow-origin']).toBeUndefined();

    const chunks: Buffer[] = [];
    for await (const chunk of res.stream()) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const text = Buffer.concat(chunks).toString('utf8');
    expect(text).toContain('event: webhook.received');
    expect(text).toContain(eventId);
    expect(text).not.toContain('hidden');
    expect(text).toContain('event: events.purged');
    expect(text).toContain('"deletedEvents":1');
  });

  it('rejects malformed JSON on /api/sessions with 400', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: { 'content-type': 'application/json' },
      payload: '{bad json',
    });
    expect(res.statusCode).toBe(400);
  });
});
