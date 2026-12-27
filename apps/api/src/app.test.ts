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
    const r1 = await ctx.app.inject({
      method: 'POST',
      url: '/in/sess_rl',
      headers: { 'x-forwarded-for': '203.0.113.1' },
      payload: '1',
    });
    const r2 = await ctx.app.inject({
      method: 'POST',
      url: '/in/sess_rl',
      headers: { 'x-forwarded-for': '203.0.113.2' },
      payload: '2',
    });
    const r3 = await ctx.app.inject({
      method: 'POST',
      url: '/in/sess_rl',
      headers: { 'x-forwarded-for': '203.0.113.3' },
      payload: '3',
    });
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    expect(r3.statusCode).toBe(429);

    const { eventId } = r1.json();
    const detail = await ctx.app.inject({ method: 'GET', url: `/api/events/${eventId}` });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().sourceIp).not.toBe('203.0.113.1');

    const health = await ctx.app.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({
      status: 'ok',
      retentionHours: 1,
      purgeWorker: 'active',
    });
  });

  it('closes active SSE streams in preClose so app.close() does not stall', async () => {
    const streamPromise = ctx.app.inject({
      method: 'GET',
      url: '/api/sessions/sess_graceful/stream',
      payloadAsStream: true,
    });

    await new Promise<void>((resolve) => {
      const wait = () =>
        ctx.sseHub.clientCount('sess_graceful') === 1 ? resolve() : setTimeout(wait, 5);
      wait();
    });

    await ctx.app.close();
    const res = await streamPromise;
    expect(res.statusCode).toBe(200);
    expect(ctx.sseHub.clientCount('sess_graceful')).toBe(0);

    // Re-open nothing; afterEach calls app.close() which is safe, keep tmpDir clean.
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

describe('HMAC verification & header redaction integration', () => {
  let tmpDir: string;
  let ctx: BuiltApp;

  const rawBody = '{"event":"invoice.paid","amount":1999}';
  const secret = 'whsec_test_secret_123';

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-hmac-'));
    ctx = await buildApp({
      config: {
        sqlitePath: path.join(tmpDir, 'test.sqlite'),
        nodeEnv: 'test',
        corsOrigin: 'http://localhost:3000',
        retentionHours: 1,
        inactiveSessionHours: 24,
        purgeIntervalMinutes: 60,
        rateLimitMax: 0,
      },
      logger: false,
    });
  });

  afterEach(async () => {
    await ctx.app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function ingestAndReadDetail(
    sessionId: string,
    payload: string,
    headers: Record<string, string | string[]> = {},
  ) {
    const ingestRes = await ctx.app.inject({
      method: 'POST',
      url: `/in/${sessionId}`,
      headers: { 'content-type': 'application/json', ...headers },
      payload,
    });
    expect(ingestRes.statusCode).toBe(200);
    const { eventId } = ingestRes.json();
    const detailRes = await ctx.app.inject({ method: 'GET', url: `/api/events/${eventId}` });
    expect(detailRes.statusCode).toBe(200);
    return detailRes.json();
  }

  async function createSessionWithConfig(body: Record<string, unknown>): Promise<string> {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(body),
    });
    expect(res.statusCode).toBe(201);
    const json = res.json();
    expect(json).not.toHaveProperty('secretKey');
    expect(json).not.toHaveProperty('secret_key');
    return json.id as string;
  }

  it('redacts sensitive headers case-insensitively including arrays while preserving non-sensitive headers', async () => {
    const detail = await ingestAndReadDetail('sess_redact', rawBody, {
      Authorization: 'Bearer top-secret',
      'X-API-Key': 'sk_live_123',
      Cookie: 'sid=abc',
      'Set-Cookie': ['a=1; HttpOnly', 'b=2; Secure'],
      'Proxy-Authorization': 'Basic Zm9vOmJhcg==',
      'X-Custom': 'visible',
    });

    expect(detail.headers.authorization).toBe('[REDACTED]');
    expect(detail.headers['x-api-key']).toBe('[REDACTED]');
    expect(detail.headers.cookie).toBe('[REDACTED]');
    expect(detail.headers['set-cookie']).toEqual(['[REDACTED]', '[REDACTED]']);
    expect(detail.headers['proxy-authorization']).toBe('[REDACTED]');
    expect(detail.headers['content-type']).toBe('application/json');
    expect(detail.headers['x-custom']).toBe('visible');
  });

  it('leaves signatureValid null when secretKey or signatureHeader is unconfigured', async () => {
    const noSecretId = await createSessionWithConfig({
      signatureHeader: 'x-sig',
      signatureAlgo: 'sha256',
    });
    const noHeaderId = await createSessionWithConfig({
      secretKey: secret,
      signatureAlgo: 'sha256',
    });
    const emptySecretId = await createSessionWithConfig({
      secretKey: '',
      signatureHeader: 'x-sig',
      signatureAlgo: 'sha256',
    });

    expect((await ingestAndReadDetail(noSecretId, rawBody, { 'x-sig': 'abc' })).signatureValid).toBeNull();
    expect((await ingestAndReadDetail(noHeaderId, rawBody, { 'x-sig': 'abc' })).signatureValid).toBeNull();
    expect((await ingestAndReadDetail(emptySecretId, rawBody, { 'x-sig': 'abc' })).signatureValid).toBeNull();
  });

  it('verifies sha256 hex/base64 digests with and without prefixes and rejects invalid/missing signatures', async () => {
    const sessionId = await createSessionWithConfig({
      secretKey: secret,
      signatureHeader: 'X-Signature-256',
      signatureAlgo: 'sha256',
    });

    const hex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const b64 = crypto.createHmac('sha256', secret).update(rawBody).digest('base64');
    const sha1Hex = crypto.createHmac('sha1', secret).update(rawBody).digest('hex');

    // Valid cases
    expect((await ingestAndReadDetail(sessionId, rawBody, { 'x-signature-256': hex })).signatureValid).toBe(1);
    expect((await ingestAndReadDetail(sessionId, rawBody, { 'X-SIGNATURE-256': hex.toUpperCase() })).signatureValid).toBe(1);
    expect((await ingestAndReadDetail(sessionId, rawBody, { 'x-signature-256': `sha256=${hex}` })).signatureValid).toBe(1);
    expect((await ingestAndReadDetail(sessionId, rawBody, { 'x-signature-256': `SHA256=${hex}` })).signatureValid).toBe(1);
    expect((await ingestAndReadDetail(sessionId, rawBody, { 'x-signature-256': b64 })).signatureValid).toBe(1);
    expect((await ingestAndReadDetail(sessionId, rawBody, { 'x-signature-256': `sha256=${b64}` })).signatureValid).toBe(1);

    // Invalid / missing cases
    expect((await ingestAndReadDetail(sessionId, rawBody)).signatureValid).toBe(0);
    expect((await ingestAndReadDetail(sessionId, rawBody, { 'x-signature-256': '' })).signatureValid).toBe(0);
    expect((await ingestAndReadDetail(sessionId, rawBody, { 'x-signature-256': 'sha256=' })).signatureValid).toBe(0);
    expect((await ingestAndReadDetail(sessionId, rawBody, { 'x-signature-256': `sha1=${sha1Hex}` })).signatureValid).toBe(0);
    expect((await ingestAndReadDetail(sessionId, 'tampered', { 'x-signature-256': `sha256=${hex}` })).signatureValid).toBe(0);
    expect((await ingestAndReadDetail(sessionId, rawBody, { 'x-signature-256': 'short' })).signatureValid).toBe(0);
    expect((await ingestAndReadDetail(sessionId, rawBody, { 'x-signature-256': `${hex}ff` })).signatureValid).toBe(0);
  });

  it('verifies sha1 hex/base64 digests with and without prefixes over exact raw bytes', async () => {
    const sessionId = await createSessionWithConfig({
      secretKey: secret,
      signatureHeader: 'x-hub-signature',
      signatureAlgo: 'sha1',
    });

    const hex = crypto.createHmac('sha1', secret).update(rawBody).digest('hex');
    const b64 = crypto.createHmac('sha1', secret).update(rawBody).digest('base64');

    expect((await ingestAndReadDetail(sessionId, rawBody, { 'x-hub-signature': hex })).signatureValid).toBe(1);
    expect((await ingestAndReadDetail(sessionId, rawBody, { 'x-hub-signature': `sha1=${hex}` })).signatureValid).toBe(1);
    expect((await ingestAndReadDetail(sessionId, rawBody, { 'x-hub-signature': b64 })).signatureValid).toBe(1);
    expect((await ingestAndReadDetail(sessionId, rawBody, { 'x-hub-signature': `sha1=${b64}` })).signatureValid).toBe(1);

    // Exact whitespace sensitivity
    const spaced = '{ "a": 1 }\n';
    const compact = '{"a":1}';
    const spacedSig = crypto.createHmac('sha1', secret).update(spaced).digest('hex');
    expect((await ingestAndReadDetail(sessionId, spaced, { 'x-hub-signature': spacedSig })).signatureValid).toBe(1);
    expect((await ingestAndReadDetail(sessionId, compact, { 'x-hub-signature': spacedSig })).signatureValid).toBe(0);
  });
});
