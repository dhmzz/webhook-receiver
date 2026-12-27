import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDatabase } from './db.js';
import { loadConfig, type AppConfig } from './config.js';
import {
  registerReplayRoutes,
  MAX_REPLAY_SNIPPET_BYTES,
} from './routes/replay.js';
import type Database from 'better-sqlite3';
import type { DnsLookupFn } from './ssrf.js';

interface RecordedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function startMockServer(
  handler: (req: http.IncomingMessage, body: Buffer, res: http.ServerResponse) => void,
): Promise<{ server: http.Server; port: number; url: string; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => handler(req, Buffer.concat(chunks), res));
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to get server address'));
        return;
      }
      resolve({
        server,
        port: addr.port,
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((resClose, rejClose) => {
            server.closeAllConnections?.();
            server.close((err) => (err ? rejClose(err) : resClose()));
          }),
      });
    });
  });
}

function seedEvent(
  db: Database.Database,
  overrides: Partial<{
    id: string;
    session_id: string;
    method: string;
    path: string;
    query_json: string;
    headers_json: string;
    content_type: string | null;
    raw_body: Buffer;
  }> = {},
): string {
  const sessionId = overrides.session_id ?? 'sess_replay';
  const eventId = overrides.id ?? `evt_${Math.random().toString(36).slice(2, 10)}`;
  db.prepare('INSERT OR IGNORE INTO sessions (id) VALUES (?)').run(sessionId);
  const rawBody = overrides.raw_body ?? Buffer.from('{"ok":true}', 'utf8');
  db.prepare(
    `INSERT INTO webhook_events
      (id, session_id, method, path, query_json, headers_json, content_type, raw_body, size_bytes, signature_valid, source_ip)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    eventId,
    sessionId,
    overrides.method ?? 'POST',
    overrides.path ?? '/in/sess_replay/hook',
    overrides.query_json ?? JSON.stringify({ orig: 'yes' }),
    overrides.headers_json ??
      JSON.stringify({
        'content-type': 'application/json',
        authorization: 'Bearer raw-secret-token',
        'x-custom': 'hello',
      }),
    overrides.content_type === undefined ? 'application/json' : overrides.content_type,
    rawBody,
    rawBody.byteLength,
    null,
    '127.0.0.1',
  );
  return eventId;
}

describe('M4 — Replay route & SSRF enforcement', () => {
  let tmpDir: string;
  let db: Database.Database;
  let app: FastifyInstance;
  let servers: Array<{ close: () => Promise<void> }>;

  async function setupApp(
    configOverrides: Partial<AppConfig> = {},
    dnsLookup?: DnsLookupFn,
  ): Promise<void> {
    if (app) {
      await app.close();
    }
    const config = loadConfig({
      sqlitePath: path.join(tmpDir, 'test.sqlite'),
      nodeEnv: 'test',
      replayTimeoutMs: 500,
      allowPrivateReplay: true,
      ...configOverrides,
    });
    app = Fastify({ logger: false });
    await registerReplayRoutes(app, { db, config, dnsLookup });
    await app.ready();
  }

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-m4-'));
    db = initDatabase(path.join(tmpDir, 'test.sqlite'));
    servers = [];
    await setupApp();
  });

  afterEach(async () => {
    for (const s of servers) {
      await s.close();
    }
    if (app) await app.close();
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('returns 404 when event does not exist', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/events/evt_missing/replay',
      payload: { targetUrl: 'http://127.0.0.1:1/hook' },
    });
    expect(res.statusCode).toBe(404);
  });

  it('returns 400 on invalid URL or non-http/https scheme', async () => {
    const eventId = seedEvent(db);
    for (const targetUrl of ['not-a-url', 'file:///etc/passwd', 'ftp://example.com/hook']) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/events/${eventId}/replay`,
        payload: { targetUrl },
      });
      expect(res.statusCode, `expected 400 for ${targetUrl}`).toBe(400);
    }
  });

  it('forwards raw auth headers when forwardHeaders is true and omits original query string', async () => {
    const recorded: RecordedRequest[] = [];
    const target = await startMockServer((req, body, res) => {
      recorded.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
      res.writeHead(201, {
        'content-type': 'application/json',
        'set-cookie': ['sid=secret1', 'csrf=secret2'],
        'x-api-key': 'downstream-key',
        'x-target-echo': 'ok',
      });
      res.end('{"replayed":true}');
    });
    servers.push(target);

    const eventId = seedEvent(db);
    const res = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/replay`,
      payload: {
        targetUrl: `${target.url}/dest?new=1`,
        forwardHeaders: true,
      },
    });

    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.status).toBe(201);
    expect(typeof json.latencyMs).toBe('number');
    expect(json.bodySnippet).toBe('{"replayed":true}');
    expect(json.truncated).toBe(false);
    // Sensitive response headers are redacted
    expect(json.headers['set-cookie']).toEqual(['[REDACTED]', '[REDACTED]']);
    expect(json.headers['x-api-key']).toBe('[REDACTED]');
    expect(json.headers['x-target-echo']).toBe('ok');

    expect(recorded).toHaveLength(1);
    expect(recorded[0].method).toBe('POST');
    expect(recorded[0].url).toBe('/dest?new=1');
    expect(recorded[0].headers.authorization).toBe('Bearer raw-secret-token');
    expect(recorded[0].headers['x-custom']).toBe('hello');
    expect(recorded[0].headers['content-type']).toBe('application/json');
    expect(recorded[0].body.toString('utf8')).toBe('{"ok":true}');
  });

  it('omits auth headers when forwardHeaders is false or omitted, while keeping content-type', async () => {
    const recorded: RecordedRequest[] = [];
    const target = await startMockServer((req, body, res) => {
      recorded.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('done');
    });
    servers.push(target);

    const eventId = seedEvent(db);

    const resFalse = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/replay`,
      payload: { targetUrl: `${target.url}/hook`, forwardHeaders: false },
    });
    expect(resFalse.statusCode).toBe(200);

    const resDefault = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/replay`,
      payload: { targetUrl: `${target.url}/hook` },
    });
    expect(resDefault.statusCode).toBe(200);

    expect(recorded).toHaveLength(2);
    for (const r of recorded) {
      expect(r.headers.authorization).toBeUndefined();
      expect(r.headers['x-custom']).toBeUndefined();
      expect(r.headers['content-type']).toBe('application/json');
    }
  });

  it('strips hop-by-hop headers and pseudo-headers when forwardHeaders is true', async () => {
    const recorded: RecordedRequest[] = [];
    const target = await startMockServer((req, body, res) => {
      recorded.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
      res.writeHead(200);
      res.end('ok');
    });
    servers.push(target);

    const eventId = seedEvent(db, {
      headers_json: JSON.stringify({
        host: 'original-catcher.example.com',
        'content-length': '99999',
        connection: 'keep-alive, x-hop-custom',
        'x-hop-custom': 'should-be-stripped',
        'keep-alive': 'timeout=5',
        'proxy-authenticate': 'Basic',
        'proxy-authorization': 'Basic secret',
        te: 'trailers',
        trailer: 'Expires',
        'transfer-encoding': 'chunked',
        upgrade: 'websocket',
        ':authority': 'evil.example',
        'content-type': 'application/json',
        'x-keep': 'yes',
      }),
    });

    const res = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/replay`,
      payload: { targetUrl: `${target.url}/strip`, forwardHeaders: true },
    });
    expect(res.statusCode).toBe(200);

    const h = recorded[0].headers;
    expect(h.host).toBe(`127.0.0.1:${target.port}`);
    expect(h['x-hop-custom']).toBeUndefined();
    expect(h['keep-alive']).toBeUndefined();
    expect(h['proxy-authenticate']).toBeUndefined();
    expect(h['proxy-authorization']).toBeUndefined();
    expect(h.te).toBeUndefined();
    expect(h.trailer).toBeUndefined();
    expect(h.upgrade).toBeUndefined();
    expect(h[':authority']).toBeUndefined();
    expect(h['x-keep']).toBe('yes');
  });

  it('does not follow 302 redirects automatically', async () => {
    let followedHit = false;
    const redirectTarget = await startMockServer((_req, _body, res) => {
      followedHit = true;
      res.writeHead(200);
      res.end('followed');
    });
    const initialTarget = await startMockServer((_req, _body, res) => {
      res.writeHead(302, { location: `${redirectTarget.url}/secret` });
      res.end('redirecting');
    });
    servers.push(redirectTarget, initialTarget);

    const eventId = seedEvent(db);
    const res = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/replay`,
      payload: { targetUrl: `${initialTarget.url}/start` },
    });

    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.status).toBe(302);
    expect(json.headers.location).toBe(`${redirectTarget.url}/secret`);
    expect(json.bodySnippet).toBe('redirecting');
    expect(followedHit).toBe(false);
  });

  it('truncates responses larger than 64 KB cleanly', async () => {
    const oversized = 'A'.repeat(MAX_REPLAY_SNIPPET_BYTES + 10_000);
    const target = await startMockServer((_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(oversized);
    });
    servers.push(target);

    const eventId = seedEvent(db);
    const res = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/replay`,
      payload: { targetUrl: `${target.url}/big` },
    });

    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.truncated).toBe(true);
    expect(Buffer.byteLength(json.bodySnippet, 'utf8')).toBe(MAX_REPLAY_SNIPPET_BYTES);
  });

  it('omits body for GET and HEAD requests', async () => {
    const recorded: RecordedRequest[] = [];
    const target = await startMockServer((req, body, res) => {
      recorded.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
      res.writeHead(200);
      res.end('ok');
    });
    servers.push(target);

    const getId = seedEvent(db, { method: 'GET', raw_body: Buffer.from('should-not-send') });
    const headId = seedEvent(db, { method: 'HEAD', raw_body: Buffer.from('should-not-send') });

    const r1 = await app.inject({
      method: 'POST',
      url: `/api/events/${getId}/replay`,
      payload: { targetUrl: `${target.url}/get` },
    });
    const r2 = await app.inject({
      method: 'POST',
      url: `/api/events/${headId}/replay`,
      payload: { targetUrl: `${target.url}/head` },
    });

    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    expect(recorded[0].method).toBe('GET');
    expect(recorded[0].body.byteLength).toBe(0);
    expect(recorded[1].method).toBe('HEAD');
    expect(recorded[1].body.byteLength).toBe(0);
  });

  it('pins the resolved IP from DNS lookup and preserves original Host header', async () => {
    let seenHost = '';
    const target = await startMockServer((req, _body, res) => {
      seenHost = req.headers.host ?? '';
      res.writeHead(200);
      res.end('pinned-ok');
    });
    servers.push(target);

    let lookupCount = 0;
    const pinnedDns: DnsLookupFn = async () => {
      lookupCount += 1;
      if (lookupCount > 1) {
        throw new Error('DNS re-resolution should not happen');
      }
      return [{ address: '127.0.0.1', family: 4 }];
    };

    await setupApp({ allowPrivateReplay: true }, pinnedDns);
    const eventId = seedEvent(db);
    const res = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/replay`,
      payload: { targetUrl: `http://rebind.example.test:${target.port}/hook` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().bodySnippet).toBe('pinned-ok');
    expect(lookupCount).toBe(1);
    expect(seenHost).toBe(`rebind.example.test:${target.port}`);
  });

  it('blocks private targets with 403 when allowPrivateReplay is false', async () => {
    const privateDns: DnsLookupFn = async () => [{ address: '10.0.0.5', family: 4 }];
    await setupApp({ allowPrivateReplay: false }, privateDns);

    const eventId = seedEvent(db);
    const targets = [
      'http://127.0.0.1:8080/hook',
      'http://169.254.169.254/latest/meta-data/',
      'http://localhost:3000/hook',
      'http://[::ffff:127.0.0.1]:8080/hook',
      'http://internal.example.com/hook',
    ];

    for (const targetUrl of targets) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/events/${eventId}/replay`,
        payload: { targetUrl },
      });
      expect(res.statusCode, `expected 403 for ${targetUrl}`).toBe(403);
    }
  });

  it('returns 504 when replay target exceeds replayTimeoutMs', async () => {
    const slowTarget = await startMockServer((_req, _body, res) => {
      // Intentionally never respond quickly
      setTimeout(() => {
        if (!res.headersSent) {
          res.writeHead(200);
          res.end('too late');
        }
      }, 1500).unref();
    });
    servers.push(slowTarget);

    await setupApp({ replayTimeoutMs: 120, allowPrivateReplay: true });
    const eventId = seedEvent(db);
    const res = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/replay`,
      payload: { targetUrl: `${slowTarget.url}/slow` },
    });

    expect(res.statusCode).toBe(504);
    expect(res.json()).toEqual({ error: 'Replay target timed out' });
  });

  it('returns 502 on network failure (connection refused)', async () => {
    // Grab an unused ephemeral port by opening and closing a server
    const temp = await startMockServer((_req, _body, res) => {
      res.writeHead(200);
      res.end('bye');
    });
    const closedUrl = temp.url;
    await temp.close();

    const eventId = seedEvent(db);
    const res = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/replay`,
      payload: { targetUrl: `${closedUrl}/down` },
    });

    expect(res.statusCode).toBe(502);
    expect(typeof res.json().error).toBe('string');
  });

  it('flags truncated true when upstream closes response prematurely', async () => {
    const abortingTarget = await startMockServer((_req, _body, res) => {
      res.writeHead(200, {
        'content-type': 'text/plain',
        'content-length': '1024',
      });
      res.write('partial');
      setTimeout(() => {
        res.socket?.destroy();
      }, 20);
    });
    servers.push(abortingTarget);

    const eventId = seedEvent(db);
    const res = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/replay`,
      payload: { targetUrl: `${abortingTarget.url}/abort` },
    });

    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.bodySnippet).toBe('partial');
    expect(json.truncated).toBe(true);
  });
});
