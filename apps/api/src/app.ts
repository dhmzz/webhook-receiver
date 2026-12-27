import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import type Database from 'better-sqlite3';
import { loadConfig, type AppConfig } from './config.js';
import { initDatabase, type WebhookEventRow } from './db.js';
import { redactHeaders, verifyHmacSignature } from './crypto.js';
import { startPurgeWorker, type PurgeResult } from './purge.js';
import { SseHub } from './sse.js';
import { registerIngestRoutes } from './routes/ingest.js';
import { registerSessionRoutes, toEventSummary } from './routes/sessions.js';
import { registerReplayRoutes } from './routes/replay.js';
import type { DnsLookupFn } from './ssrf.js';
import { extractPathname } from './utils.js';

export interface BuildAppOptions {
  config?: Partial<AppConfig>;
  logger?: boolean;
  dnsLookup?: DnsLookupFn;
}

export interface BuiltApp {
  app: FastifyInstance;
  db: Database.Database;
  config: AppConfig;
  sseHub: SseHub;
  runPurgeNow: () => PurgeResult;
}

function isRateLimitedUrl(rawUrl: string): boolean {
  const pathname = extractPathname(rawUrl);
  return (
    pathname.startsWith('/in/') ||
    (pathname.startsWith('/api/events/') && pathname.endsWith('/replay'))
  );
}

export async function buildApp(options: BuildAppOptions = {}): Promise<BuiltApp> {
  const config = loadConfig(options.config);
  const db = initDatabase(config.sqlitePath);
  const sseHub = new SseHub(config.corsOrigin);

  const app = Fastify({
    logger: options.logger ?? config.nodeEnv !== 'test',
    bodyLimit: config.maxBodyBytes,
    trustProxy: false,
  });

  await app.register(cors, {
    origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',').map((s) => s.trim()),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'],
  });

  if (config.rateLimitMax > 0) {
    await app.register(rateLimit, {
      max: config.rateLimitMax,
      timeWindow: config.rateLimitWindowMs,
      allowList: (req) => !isRateLimitedUrl(req.url),
    });
  }

  // Raw-first ingestion: remove default JSON/text parsers so invalid JSON or arbitrary
  // Content-Types are always captured as exact raw Buffers without 400 rejection.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, body);
  });

  // Allow JSON API routes (/api/*) to parse JSON bodies cleanly while keeping /in/* raw
  app.addHook('preValidation', async (request, reply) => {
    if (!request.url.startsWith('/api/')) return;
    if (!Buffer.isBuffer(request.body)) return;
    if (request.body.byteLength === 0) {
      request.body = undefined;
      return;
    }
    const contentType = String(request.headers['content-type'] ?? '').toLowerCase();
    if (!contentType.includes('application/json')) return;
    try {
      request.body = JSON.parse(request.body.toString('utf8'));
    } catch {
      return reply.code(400).send({ error: 'Invalid JSON body' });
    }
  });

  app.get('/health', async () => ({
    status: 'ok',
    retentionHours: config.retentionHours,
    purgeWorker: 'active',
  }));

  const selectEventForBroadcast = db.prepare(
    `SELECT id, session_id, method, path, query_json, headers_json,
            content_type, raw_body, size_bytes, signature_valid, source_ip, created_at
     FROM webhook_events WHERE id = ?`,
  );

  await registerIngestRoutes(app, {
    db,
    config,
    verifySignature: verifyHmacSignature,
    onEventReceived: (eventId, sessionId) => {
      if (sseHub.clientCount(sessionId) === 0) return;
      const row = selectEventForBroadcast.get(eventId) as WebhookEventRow | undefined;
      if (!row) return;
      sseHub.broadcast(sessionId, 'webhook.received', toEventSummary(row));
    },
  });

  await registerSessionRoutes(app, {
    db,
    config,
    sseHub,
    redactHeaders,
  });

  await registerReplayRoutes(app, {
    db,
    config,
    dnsLookup: options.dnsLookup,
  });

  const purgeWorker = startPurgeWorker(db, config, (result) => {
    for (const [sessionId, deletedEvents] of Object.entries(result.deletedBySession)) {
      if (deletedEvents > 0) {
        sseHub.broadcast(sessionId, 'events.purged', { deletedEvents });
      }
    }
  });

  app.addHook('preClose', async () => {
    purgeWorker.stop();
    sseHub.closeAll();
  });

  app.addHook('onClose', async () => {
    db.close();
  });

  return {
    app,
    db,
    config,
    sseHub,
    runPurgeNow: purgeWorker.runNow,
  };
}
