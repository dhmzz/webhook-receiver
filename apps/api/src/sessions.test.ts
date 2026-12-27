import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { initDatabase, type WebhookEventRow } from './db.js';
import { loadConfig, type AppConfig } from './config.js';
import { SseHub } from './sse.js';
import {
  isLikelyBinary,
  toEventSummary,
  registerSessionRoutes,
  type EventSummary,
  type EventDetail,
} from './routes/sessions.js';

const SENSITIVE = new Set(['authorization', 'cookie', 'set-cookie', 'x-api-key', 'proxy-authorization']);

function stubRedactHeaders(
  headers: Record<string, string | string[] | undefined>,
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined) continue;
    out[k] = SENSITIVE.has(k.toLowerCase()) ? '[REDACTED]' : v;
  }
  return out;
}

describe('M3 — Session API, event feed/detail & SSE hub', () => {
  let tmpDir: string;
  let db: Database.Database;
  let config: AppConfig;
  let sseHub: SseHub;
  let app: FastifyInstance;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-m3-'));
    config = loadConfig({
      sqlitePath: path.join(tmpDir, 'test.sqlite'),
      publicBaseUrl: 'http://localhost:4000',
      nodeEnv: 'test',
    });
    db = initDatabase(config.sqlitePath);
    sseHub = new SseHub();
    app = Fastify({ logger: false });
    await registerSessionRoutes(app, {
      db,
      config,
      sseHub,
      redactHeaders: stubRedactHeaders,
    });
    await app.ready();
  });

  afterEach(async () => {
    vi.useRealTimers();
    sseHub.closeAll();
    await app.close();
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function insertEvent(opts: {
    id: string;
    sessionId: string;
    method?: string;
    path?: string;
    query?: Record<string, unknown>;
    headers?: Record<string, string | string[]>;
    contentType?: string | null;
    rawBody: Buffer;
    signatureValid?: number | null;
    sourceIp?: string | null;
    createdAt?: string;
  }): void {
    db.prepare(`INSERT OR IGNORE INTO sessions (id) VALUES (?)`).run(opts.sessionId);
    db.prepare(
      `INSERT INTO webhook_events (
        id, session_id, method, path, query_json, headers_json,
        content_type, raw_body, size_bytes, signature_valid, source_ip, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))`,
    ).run(
      opts.id,
      opts.sessionId,
      opts.method ?? 'POST',
      opts.path ?? `/in/${opts.sessionId}`,
      JSON.stringify(opts.query ?? {}),
      JSON.stringify(opts.headers ?? {}),
      opts.contentType ?? null,
      opts.rawBody,
      opts.rawBody.byteLength,
      opts.signatureValid ?? null,
      opts.sourceIp ?? '127.0.0.1',
      opts.createdAt ?? null,
    );
  }

  describe('Sessions CRUD', () => {
    it('POST /api/sessions creates a session with defaults when body is omitted', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/sessions',
      });

      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body.id).toMatch(/^sess_[0-9a-f]{24}$/);
      expect(body.webhookUrl).toBe(`http://localhost:4000/in/${body.id}`);
      expect(body.hasSecretKey).toBe(false);
      expect(body.signatureHeader).toBeNull();
      expect(body.signatureAlgo).toBe('sha256');
      expect(body).not.toHaveProperty('secretKey');
      expect(body).not.toHaveProperty('secret_key');
    });

    it('POST /api/sessions stores HMAC config without exposing plaintext secret', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/sessions',
        payload: {
          secretKey: 'top-secret-hmac',
          signatureHeader: 'X-Hub-Signature',
          signatureAlgo: 'sha1',
        },
      });

      expect(res.statusCode).toBe(201);
      const created = res.json();
      expect(created.hasSecretKey).toBe(true);
      expect(created.signatureHeader).toBe('X-Hub-Signature');
      expect(created.signatureAlgo).toBe('sha1');
      expect(JSON.stringify(created)).not.toContain('top-secret-hmac');

      const getRes = await app.inject({
        method: 'GET',
        url: `/api/sessions/${created.id}`,
      });
      expect(getRes.statusCode).toBe(200);
      const fetched = getRes.json();
      expect(fetched).toMatchObject({
        id: created.id,
        webhookUrl: `http://localhost:4000/in/${created.id}`,
        hasSecretKey: true,
        signatureHeader: 'X-Hub-Signature',
        signatureAlgo: 'sha1',
      });
      expect(typeof fetched.createdAt).toBe('string');
      expect(typeof fetched.lastActiveAt).toBe('string');
      expect(JSON.stringify(fetched)).not.toContain('top-secret-hmac');
    });

    it('GET /api/sessions/:sessionId returns 404 when missing', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/sessions/sess_missing' });
      expect(res.statusCode).toBe(404);
    });

    it('PATCH /api/sessions/:sessionId updates and clears secretKey/signatureHeader', async () => {
      const createRes = await app.inject({ method: 'POST', url: '/api/sessions' });
      const { id } = createRes.json();

      const patch1 = await app.inject({
        method: 'PATCH',
        url: `/api/sessions/${id}`,
        payload: {
          secretKey: 'my-secret',
          signatureHeader: 'x-sig',
          signatureAlgo: 'sha256',
        },
      });
      expect(patch1.statusCode).toBe(200);
      expect(patch1.json()).toMatchObject({
        id,
        hasSecretKey: true,
        signatureHeader: 'x-sig',
        signatureAlgo: 'sha256',
      });
      expect(JSON.stringify(patch1.json())).not.toContain('my-secret');

      // Clear with empty string
      const patch2 = await app.inject({
        method: 'PATCH',
        url: `/api/sessions/${id}`,
        payload: { secretKey: '', signatureHeader: '' },
      });
      expect(patch2.statusCode).toBe(200);
      expect(patch2.json()).toMatchObject({
        id,
        hasSecretKey: false,
        signatureHeader: null,
        signatureAlgo: 'sha256',
      });

      // Set again and clear with null
      await app.inject({
        method: 'PATCH',
        url: `/api/sessions/${id}`,
        payload: { secretKey: 'another-secret', signatureHeader: 'x-sig-2', signatureAlgo: 'sha1' },
      });
      const patch3 = await app.inject({
        method: 'PATCH',
        url: `/api/sessions/${id}`,
        payload: { secretKey: null, signatureHeader: null },
      });
      expect(patch3.statusCode).toBe(200);
      expect(patch3.json()).toMatchObject({
        id,
        hasSecretKey: false,
        signatureHeader: null,
        signatureAlgo: 'sha1',
      });

      // 404 when missing
      const missing = await app.inject({
        method: 'PATCH',
        url: '/api/sessions/sess_does_not_exist',
        payload: { signatureAlgo: 'sha1' },
      });
      expect(missing.statusCode).toBe(404);

      // 400 on invalid algo
      const invalid = await app.inject({
        method: 'PATCH',
        url: `/api/sessions/${id}`,
        payload: { signatureAlgo: 'md5' },
      });
      expect(invalid.statusCode).toBe(400);
    });
  });

  describe('Event listing, search, detail, and deletion', () => {
    it('lists events ordered newest first with pagination and lightweight previews', async () => {
      insertEvent({
        id: 'evt_1',
        sessionId: 'sess_feed',
        method: 'GET',
        path: '/in/sess_feed/one',
        contentType: 'text/plain',
        rawBody: Buffer.from('first\nline   with\tspaces'),
        createdAt: '2025-01-01 10:00:00',
      });
      insertEvent({
        id: 'evt_2',
        sessionId: 'sess_feed',
        method: 'POST',
        path: '/in/sess_feed/two',
        contentType: 'application/json',
        rawBody: Buffer.from('x'.repeat(250)),
        createdAt: '2025-01-01 10:00:00', // same timestamp -> rowid DESC puts evt_2 ahead
      });
      insertEvent({
        id: 'evt_3',
        sessionId: 'sess_feed',
        method: 'PUT',
        path: '/in/sess_feed/three',
        contentType: 'application/octet-stream',
        rawBody: Buffer.from([0x00, 0xff, 0x10, 0xfe, 0x89]),
        createdAt: '2025-01-01 10:01:00',
      });

      const page1 = await app.inject({
        method: 'GET',
        url: '/api/sessions/sess_feed/events?limit=2&offset=0',
      });
      expect(page1.statusCode).toBe(200);
      const data1 = page1.json() as { items: EventSummary[]; total: number; hasMore: boolean };
      expect(data1.total).toBe(3);
      expect(data1.hasMore).toBe(true);
      expect(data1.items.map((i) => i.id)).toEqual(['evt_3', 'evt_2']);
      expect(data1.items[0]?.preview).toBe('[binary 5 bytes]');
      expect(data1.items[1]?.preview).toBe('x'.repeat(160));
      expect(data1.items[0]).not.toHaveProperty('body');
      expect(data1.items[0]).not.toHaveProperty('headers');

      const page2 = await app.inject({
        method: 'GET',
        url: '/api/sessions/sess_feed/events?limit=2&offset=2',
      });
      expect(page2.statusCode).toBe(200);
      const data2 = page2.json() as { items: EventSummary[]; total: number; hasMore: boolean };
      expect(data2.total).toBe(3);
      expect(data2.hasMore).toBe(false);
      expect(data2.items.map((i) => i.id)).toEqual(['evt_1']);
      expect(data2.items[0]?.preview).toBe('first line with spaces');
    });

    it('filters events with q across method, path, and body while escaping LIKE wildcards', async () => {
      insertEvent({
        id: 'evt_match_pct',
        sessionId: 'sess_q',
        method: 'POST',
        path: '/in/sess_q/discount',
        contentType: 'text/plain',
        rawBody: Buffer.from('discount is 50%_off\\now'),
      });
      insertEvent({
        id: 'evt_other',
        sessionId: 'sess_q',
        method: 'GET',
        path: '/in/sess_q/alpha/hook',
        contentType: 'text/plain',
        rawBody: Buffer.from('discount is 500XoffZnow'),
      });

      const pctRes = await app.inject({
        method: 'GET',
        url: '/api/sessions/sess_q/events?q=' + encodeURIComponent('50%_off\\now'),
      });
      expect(pctRes.statusCode).toBe(200);
      expect(pctRes.json().items.map((i: EventSummary) => i.id)).toEqual(['evt_match_pct']);

      const pathRes = await app.inject({
        method: 'GET',
        url: '/api/sessions/sess_q/events?q=alpha/hook',
      });
      expect(pathRes.statusCode).toBe(200);
      expect(pathRes.json().items.map((i: EventSummary) => i.id)).toEqual(['evt_other']);

      const methodRes = await app.inject({
        method: 'GET',
        url: '/api/sessions/sess_q/events?q=GET',
      });
      expect(methodRes.statusCode).toBe(200);
      expect(methodRes.json().items.map((i: EventSummary) => i.id)).toEqual(['evt_other']);
    });

    it('GET /api/events/:eventId returns redacted headers and utf8/base64 bodyEncoding', async () => {
      insertEvent({
        id: 'evt_text',
        sessionId: 'sess_det',
        method: 'POST',
        path: '/in/sess_det/hook',
        query: { attempt: '1' },
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer secret-token',
          'x-custom': 'keep-me',
        },
        contentType: 'application/json',
        rawBody: Buffer.from('{"ok":true}'),
        signatureValid: 1,
      });

      const binBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
      insertEvent({
        id: 'evt_bin',
        sessionId: 'sess_det',
        method: 'POST',
        path: '/in/sess_det/upload',
        contentType: 'application/octet-stream',
        rawBody: binBytes,
      });

      const textRes = await app.inject({ method: 'GET', url: '/api/events/evt_text' });
      expect(textRes.statusCode).toBe(200);
      const detail = textRes.json() as EventDetail;
      expect(detail).toMatchObject({
        id: 'evt_text',
        sessionId: 'sess_det',
        method: 'POST',
        path: '/in/sess_det/hook',
        query: { attempt: '1' },
        headers: {
          'content-type': 'application/json',
          authorization: '[REDACTED]',
          'x-custom': 'keep-me',
        },
        contentType: 'application/json',
        bodyEncoding: 'utf8',
        body: '{"ok":true}',
        sizeBytes: 11,
        signatureValid: 1,
      });

      const binRes = await app.inject({ method: 'GET', url: '/api/events/evt_bin' });
      expect(binRes.statusCode).toBe(200);
      const binDetail = binRes.json() as EventDetail;
      expect(binDetail.bodyEncoding).toBe('base64');
      expect(binDetail.body).toBe(binBytes.toString('base64'));

      const missingRes = await app.inject({ method: 'GET', url: '/api/events/evt_missing' });
      expect(missingRes.statusCode).toBe(404);
    });

    it('DELETE individual event and clear all session events', async () => {
      insertEvent({ id: 'evt_a', sessionId: 'sess_del', rawBody: Buffer.from('a') });
      insertEvent({ id: 'evt_b', sessionId: 'sess_del', rawBody: Buffer.from('b') });
      insertEvent({ id: 'evt_c', sessionId: 'sess_del', rawBody: Buffer.from('c') });

      const delOne = await app.inject({ method: 'DELETE', url: '/api/events/evt_a' });
      expect(delOne.statusCode).toBe(200);
      expect(delOne.json()).toEqual({ deleted: true });

      const delMissing = await app.inject({ method: 'DELETE', url: '/api/events/evt_a' });
      expect(delMissing.statusCode).toBe(404);

      const delAll = await app.inject({ method: 'DELETE', url: '/api/sessions/sess_del/events' });
      expect(delAll.statusCode).toBe(200);
      expect(delAll.json()).toEqual({ deleted: 2 });

      const remaining = await app.inject({ method: 'GET', url: '/api/sessions/sess_del/events' });
      expect(remaining.json().total).toBe(0);
    });
  });

  describe('Helpers', () => {
    it('detects binary vs UTF-8 text payloads accurately', () => {
      expect(isLikelyBinary(Buffer.from('{"hello":"world 🚀"}'), 'application/json')).toBe(false);
      expect(isLikelyBinary(Buffer.from('{broken json'), 'application/json')).toBe(false);
      expect(isLikelyBinary(Buffer.alloc(0), 'application/octet-stream')).toBe(false);
      expect(isLikelyBinary(Buffer.from([0x01, 0x02, 0x00, 0x03]), 'text/plain')).toBe(true);
      expect(isLikelyBinary(Buffer.from([0xff, 0xfe, 0x89]), null)).toBe(true);
      expect(isLikelyBinary(Buffer.from('plain bytes'), 'image/png')).toBe(true);
    });

    it('formats EventSummary with single-line 160-char preview', () => {
      const row: WebhookEventRow = {
        id: 'evt_sum',
        session_id: 'sess_sum',
        method: 'POST',
        path: '/in/sess_sum',
        query_json: '{}',
        headers_json: '{}',
        content_type: 'text/plain',
        raw_body: Buffer.from('  hello\n\nworld   '),
        size_bytes: 17,
        signature_valid: null,
        source_ip: '127.0.0.1',
        created_at: '2025-01-01 00:00:00',
      };
      expect(toEventSummary(row)).toEqual({
        id: 'evt_sum',
        sessionId: 'sess_sum',
        method: 'POST',
        path: '/in/sess_sum',
        contentType: 'text/plain',
        sizeBytes: 17,
        signatureValid: null,
        sourceIp: '127.0.0.1',
        preview: 'hello world',
        createdAt: '2025-01-01 00:00:00',
      });
    });
  });

  describe('SseHub and stream route', () => {
    it('streams SSE events with required headers, CORS origin echo, and cleans up on disconnect', async () => {
      const injectPromise = app.inject({
        method: 'GET',
        url: '/api/sessions/sess_live/stream',
        headers: { origin: 'http://localhost:3000' },
        payloadAsStream: true,
      });

      // Wait briefly for the route handler to hijack the reply and register the client
      await new Promise<void>((resolve) => {
        const waitForClient = () => {
          if (sseHub.clientCount('sess_live') === 1) resolve();
          else setTimeout(waitForClient, 5);
        };
        waitForClient();
      });

      expect(sseHub.clientCount('sess_live')).toBe(1);
      expect(sseHub.clientCount()).toBe(1);

      sseHub.broadcast('sess_live', 'webhook.received', { id: 'evt_live' });
      sseHub.broadcast('sess_other', 'webhook.received', { id: 'evt_other' });

      // Ending the stream via closeAll allows app.inject() to complete cleanly without TCP sockets
      sseHub.closeAll();

      const res = await injectPromise;
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toBe('text/event-stream');
      expect(res.headers['cache-control']).toBe('no-cache, no-transform');
      expect(res.headers['x-accel-buffering']).toBe('no');
      expect(res.headers['access-control-allow-origin']).toBe('http://localhost:3000');

      const chunks: Buffer[] = [];
      for await (const chunk of res.stream()) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const body = Buffer.concat(chunks).toString('utf8');
      expect(body).toContain('event: webhook.received\ndata: {"id":"evt_live"}\n\n');
      expect(body).not.toContain('evt_other');
      expect(sseHub.clientCount()).toBe(0);
    });

    it('sends : ping heartbeat every 25s using a single unref interval and clears on closeAll', () => {
      vi.useFakeTimers();
      const hub = new SseHub();

      const makeMockReply = () => {
        const reqRaw = new EventEmitter();
        const written: string[] = [];
        const rawRes = {
          writeHead: vi.fn(),
          flushHeaders: vi.fn(),
          write: vi.fn((chunk: string) => {
            written.push(chunk);
            return true;
          }),
          end: vi.fn(),
          destroyed: false,
          writableEnded: false,
        };
        const reply = {
          request: { headers: { origin: 'https://example.test' }, raw: reqRaw },
          hijack: vi.fn(),
          raw: rawRes,
        } as unknown as FastifyReply;
        return { reply, reqRaw, written, rawRes };
      };

      const c1 = makeMockReply();
      const c2 = makeMockReply();

      hub.addClient('sess_1', c1.reply);
      hub.addClient('sess_2', c2.reply);

      expect(hub.clientCount()).toBe(2);
      expect(hub.clientCount('sess_1')).toBe(1);
      expect(c1.reply.hijack).toHaveBeenCalledTimes(1);
      expect(c1.rawRes.writeHead).toHaveBeenCalledWith(
        200,
        expect.objectContaining({
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
          'Access-Control-Allow-Origin': 'https://example.test',
        }),
      );

      vi.advanceTimersByTime(25_000);
      expect(c1.written).toEqual([': ping\n\n']);
      expect(c2.written).toEqual([': ping\n\n']);

      // Simulate client 1 disconnect
      c1.reqRaw.emit('close');
      expect(hub.clientCount('sess_1')).toBe(0);
      expect(hub.clientCount()).toBe(1);

      vi.advanceTimersByTime(25_000);
      expect(c1.written).toHaveLength(1);
      expect(c2.written).toEqual([': ping\n\n', ': ping\n\n']);

      hub.closeAll();
      expect(hub.clientCount()).toBe(0);
      expect(c2.rawRes.end).toHaveBeenCalledTimes(1);

      // No further pings after closeAll
      vi.advanceTimersByTime(50_000);
      expect(c2.written).toHaveLength(2);
    });
  });
});
