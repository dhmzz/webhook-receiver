import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import type { AppConfig } from '../config.js';
import type { SessionRow } from '../db.js';

export interface IngestContext {
  db: Database.Database;
  config: AppConfig;
  onEventReceived?: (eventId: string, sessionId: string) => void;
  verifySignature?: (
    session: Pick<SessionRow, 'secret_key' | 'signature_header' | 'signature_algo'>,
    headers: FastifyRequest['headers'],
    rawBody: Buffer,
  ) => number | null;
}

function extractPathname(rawUrl: string): string {
  const qIndex = rawUrl.indexOf('?');
  return qIndex === -1 ? rawUrl : rawUrl.slice(0, qIndex);
}

function normalizeContentType(header: string | string[] | undefined): string | null {
  if (!header) return null;
  const value = Array.isArray(header) ? header[0] : header;
  return value ? value.trim() : null;
}

export async function registerIngestRoutes(app: FastifyInstance, ctx: IngestContext): Promise<void> {
  const ensureSessionStmt = ctx.db.prepare(
    `INSERT OR IGNORE INTO sessions (id) VALUES (?)`,
  );
  const touchSessionStmt = ctx.db.prepare(
    `UPDATE sessions SET last_active_at = datetime('now') WHERE id = ?`,
  );
  const getSessionStmt = ctx.db.prepare(
    `SELECT id, secret_key, signature_header, signature_algo FROM sessions WHERE id = ?`,
  );
  const insertEventStmt = ctx.db.prepare(
    `INSERT INTO webhook_events (
      id, session_id, method, path, query_json, headers_json,
      content_type, raw_body, size_bytes, signature_valid, source_ip
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const persistEvent = ctx.db.transaction(
    (params: {
      eventId: string;
      sessionId: string;
      method: string;
      pathname: string;
      queryJson: string;
      headersJson: string;
      contentType: string | null;
      rawBody: Buffer;
      sourceIp: string | null;
      headers: FastifyRequest['headers'];
    }) => {
      ensureSessionStmt.run(params.sessionId);
      touchSessionStmt.run(params.sessionId);

      const session = getSessionStmt.get(params.sessionId) as Pick<
        SessionRow,
        'id' | 'secret_key' | 'signature_header' | 'signature_algo'
      >;

      const signatureValid = ctx.verifySignature
        ? ctx.verifySignature(session, params.headers, params.rawBody)
        : null;

      insertEventStmt.run(
        params.eventId,
        params.sessionId,
        params.method,
        params.pathname,
        params.queryJson,
        params.headersJson,
        params.contentType,
        params.rawBody,
        params.rawBody.byteLength,
        signatureValid,
        params.sourceIp,
      );
    },
  );

  const handleIngest = async (
    request: FastifyRequest<{ Params: { sessionId: string; '*': string } }>,
    reply: FastifyReply,
  ) => {
    const sessionId = request.params.sessionId;
    if (!sessionId || sessionId.length > 128 || !/^[A-Za-z0-9_-]+$/.test(sessionId)) {
      return reply.code(400).send({ error: 'Invalid sessionId' });
    }

    const rawBody = Buffer.isBuffer(request.body)
      ? request.body
      : typeof request.body === 'string'
        ? Buffer.from(request.body, 'utf8')
        : Buffer.alloc(0);

    if (rawBody.byteLength > ctx.config.maxBodyBytes) {
      return reply.code(413).send({ error: 'Payload Too Large' });
    }

    const eventId = `evt_${crypto.randomBytes(12).toString('hex')}`;
    const pathname = extractPathname(request.url);
    const queryObj = (request.query && typeof request.query === 'object') ? request.query : {};
    const contentType = normalizeContentType(request.headers['content-type']);

    persistEvent({
      eventId,
      sessionId,
      method: request.method.toUpperCase(),
      pathname,
      queryJson: JSON.stringify(queryObj),
      headersJson: JSON.stringify(request.headers),
      contentType,
      rawBody,
      sourceIp: request.ip || null,
      headers: request.headers,
    });

    ctx.onEventReceived?.(eventId, sessionId);

    return reply.code(200).send({ received: true, eventId });
  };

  app.all('/in/:sessionId', handleIngest);
  app.all('/in/:sessionId/*', handleIngest);
}
