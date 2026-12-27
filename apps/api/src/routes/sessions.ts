import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { SessionRow, WebhookEventRow } from '../db.js';
import type { SseHub } from '../sse.js';

export interface EventSummary {
  id: string;
  sessionId: string;
  method: string;
  path: string;
  contentType: string | null;
  sizeBytes: number;
  signatureValid: number | null;
  sourceIp: string | null;
  preview: string;
  createdAt: string;
}

export interface EventDetail {
  id: string;
  sessionId: string;
  method: string;
  path: string;
  query: Record<string, unknown>;
  headers: Record<string, string | string[]>;
  contentType: string | null;
  bodyEncoding: 'utf8' | 'base64';
  body: string;
  sizeBytes: number;
  signatureValid: number | null;
  sourceIp: string | null;
  createdAt: string;
}

const BINARY_MIME_PREFIXES = ['image/', 'audio/', 'video/', 'font/'];
const BINARY_MIME_TYPES = new Set([
  'application/octet-stream',
  'application/pdf',
  'application/zip',
  'application/gzip',
  'application/x-gzip',
  'application/x-tar',
  'application/wasm',
  'application/protobuf',
  'application/x-protobuf',
  'application/msgpack',
]);

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

export function isLikelyBinary(buf: Buffer, contentType: string | null): boolean {
  if (buf.length === 0) {
    return false;
  }

  if (contentType) {
    const mime = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
    if (
      BINARY_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix)) ||
      BINARY_MIME_TYPES.has(mime)
    ) {
      return true;
    }
  }

  const sampleLength = Math.min(buf.length, 8192);
  let controlBytes = 0;
  for (let i = 0; i < sampleLength; i++) {
    const b = buf[i]!;
    if (b === 0x00) {
      return true;
    }
    if (b < 0x09 || (b >= 0x0e && b <= 0x1f)) {
      controlBytes++;
    }
  }
  if (controlBytes / sampleLength > 0.1) {
    return true;
  }

  try {
    let checkBuf = buf.length <= 1_048_576 ? buf : buf.subarray(0, sampleLength);
    if (checkBuf.length < buf.length) {
      // Avoid failing on a valid multibyte UTF-8 sequence split at the sample boundary
      let trim = 0;
      while (trim < 3 && trim < checkBuf.length) {
        const last = checkBuf[checkBuf.length - 1 - trim]!;
        if ((last & 0xc0) === 0x80) {
          trim++;
        } else if ((last & 0xc0) === 0xc0) {
          trim++;
          break;
        } else {
          break;
        }
      }
      if (trim > 0) {
        checkBuf = checkBuf.subarray(0, checkBuf.length - trim);
      }
    }
    utf8Decoder.decode(checkBuf);
    return false;
  } catch {
    return true;
  }
}

export function toEventSummary(row: WebhookEventRow): EventSummary {
  const preview = isLikelyBinary(row.raw_body, row.content_type)
    ? `[binary ${row.size_bytes} bytes]`
    : row.raw_body.toString('utf8').replace(/\s+/g, ' ').trim().slice(0, 160);

  return {
    id: row.id,
    sessionId: row.session_id,
    method: row.method,
    path: row.path,
    contentType: row.content_type,
    sizeBytes: row.size_bytes,
    signatureValid: row.signature_valid,
    sourceIp: row.source_ip,
    preview,
    createdAt: row.created_at,
  };
}

const sessionConfigSchema = z.object({
  secretKey: z.string().nullable().optional(),
  signatureHeader: z.string().nullable().optional(),
  signatureAlgo: z.enum(['sha256', 'sha1']).optional(),
});

const listEventsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
  q: z.string().optional(),
});

function formatSessionResponse(row: SessionRow, publicBaseUrl: string) {
  return {
    id: row.id,
    webhookUrl: `${publicBaseUrl}/in/${row.id}`,
    hasSecretKey: row.secret_key !== null && row.secret_key.length > 0,
    signatureHeader: row.signature_header,
    signatureAlgo: row.signature_algo,
    createdAt: row.created_at,
    lastActiveAt: row.last_active_at,
  };
}

function safeParseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore malformed stored JSON and fall back to empty object
  }
  return {};
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

export async function registerSessionRoutes(
  app: FastifyInstance,
  ctx: {
    db: Database.Database;
    config: AppConfig;
    sseHub: SseHub;
    redactHeaders: (
      h: Record<string, string | string[] | undefined>,
    ) => Record<string, string | string[]>;
  },
): Promise<void> {
  app.post('/api/sessions', async (req, reply) => {
    const parsed = sessionConfigSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid session configuration', details: parsed.error.flatten() });
    }

    const id = `sess_${crypto.randomBytes(12).toString('hex')}`;
    const secretKey =
      parsed.data.secretKey === '' || parsed.data.secretKey == null ? null : parsed.data.secretKey;
    const signatureHeader =
      parsed.data.signatureHeader == null || parsed.data.signatureHeader.trim() === ''
        ? null
        : parsed.data.signatureHeader.trim();
    const signatureAlgo = parsed.data.signatureAlgo ?? 'sha256';

    ctx.db
      .prepare(
        `INSERT INTO sessions (id, secret_key, signature_header, signature_algo)
         VALUES (?, ?, ?, ?)`,
      )
      .run(id, secretKey, signatureHeader, signatureAlgo);

    return reply.code(201).send({
      id,
      webhookUrl: `${ctx.config.publicBaseUrl}/in/${id}`,
      hasSecretKey: secretKey !== null,
      signatureHeader,
      signatureAlgo,
    });
  });

  app.get<{ Params: { sessionId: string } }>('/api/sessions/:sessionId', async (req, reply) => {
    const row = ctx.db
      .prepare('SELECT * FROM sessions WHERE id = ?')
      .get(req.params.sessionId) as SessionRow | undefined;

    if (!row) {
      return reply.code(404).send({ error: 'Session not found' });
    }

    return reply.code(200).send(formatSessionResponse(row, ctx.config.publicBaseUrl));
  });

  app.patch<{ Params: { sessionId: string } }>('/api/sessions/:sessionId', async (req, reply) => {
    const parsed = sessionConfigSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid session configuration', details: parsed.error.flatten() });
    }

    const existing = ctx.db
      .prepare('SELECT * FROM sessions WHERE id = ?')
      .get(req.params.sessionId) as SessionRow | undefined;

    if (!existing) {
      return reply.code(404).send({ error: 'Session not found' });
    }

    const hasSecretKeyField = Object.prototype.hasOwnProperty.call(parsed.data, 'secretKey');
    const hasHeaderField = Object.prototype.hasOwnProperty.call(parsed.data, 'signatureHeader');

    const nextSecretKey = hasSecretKeyField
      ? parsed.data.secretKey === '' || parsed.data.secretKey == null
        ? null
        : parsed.data.secretKey
      : existing.secret_key;

    const nextHeader = hasHeaderField
      ? parsed.data.signatureHeader == null || parsed.data.signatureHeader.trim() === ''
        ? null
        : parsed.data.signatureHeader.trim()
      : existing.signature_header;

    const nextAlgo = parsed.data.signatureAlgo ?? existing.signature_algo;

    ctx.db
      .prepare(
        `UPDATE sessions
         SET secret_key = ?, signature_header = ?, signature_algo = ?, last_active_at = datetime('now')
         WHERE id = ?`,
      )
      .run(nextSecretKey, nextHeader, nextAlgo, req.params.sessionId);

    const updated = ctx.db
      .prepare('SELECT * FROM sessions WHERE id = ?')
      .get(req.params.sessionId) as SessionRow;

    return reply.code(200).send(formatSessionResponse(updated, ctx.config.publicBaseUrl));
  });

  app.get<{ Params: { sessionId: string } }>(
    '/api/sessions/:sessionId/events',
    async (req, reply) => {
      const parsed = listEventsQuerySchema.safeParse(req.query ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid query parameters', details: parsed.error.flatten() });
      }

      const { limit, offset, q } = parsed.data;
      const trimmedQ = q?.trim() ?? '';

      let countSql = 'SELECT COUNT(*) AS total FROM webhook_events WHERE session_id = ?';
      let rowsSql = 'SELECT * FROM webhook_events WHERE session_id = ?';
      const params: Array<string | number> = [req.params.sessionId];

      if (trimmedQ.length > 0) {
        const pattern = `%${escapeLikePattern(trimmedQ)}%`;
        const filterClause = ` AND (method LIKE ? ESCAPE '\\' OR path LIKE ? ESCAPE '\\' OR CAST(raw_body AS TEXT) LIKE ? ESCAPE '\\')`;
        countSql += filterClause;
        rowsSql += filterClause;
        params.push(pattern, pattern, pattern);
      }

      rowsSql += ' ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?';

      const countRow = ctx.db.prepare(countSql).get(...params) as { total: number };
      const rows = ctx.db.prepare(rowsSql).all(...params, limit, offset) as WebhookEventRow[];

      return reply.code(200).send({
        items: rows.map(toEventSummary),
        total: countRow.total,
        hasMore: offset + rows.length < countRow.total,
      });
    },
  );

  app.get<{ Params: { eventId: string } }>('/api/events/:eventId', async (req, reply) => {
    const row = ctx.db
      .prepare('SELECT * FROM webhook_events WHERE id = ?')
      .get(req.params.eventId) as WebhookEventRow | undefined;

    if (!row) {
      return reply.code(404).send({ error: 'Event not found' });
    }

    const query = safeParseJsonObject(row.query_json);
    const rawHeaders = safeParseJsonObject(row.headers_json) as Record<
      string,
      string | string[] | undefined
    >;
    const headers = ctx.redactHeaders(rawHeaders);
    const binary = isLikelyBinary(row.raw_body, row.content_type);

    const detail: EventDetail = {
      id: row.id,
      sessionId: row.session_id,
      method: row.method,
      path: row.path,
      query,
      headers,
      contentType: row.content_type,
      bodyEncoding: binary ? 'base64' : 'utf8',
      body: binary ? row.raw_body.toString('base64') : row.raw_body.toString('utf8'),
      sizeBytes: row.size_bytes,
      signatureValid: row.signature_valid,
      sourceIp: row.source_ip,
      createdAt: row.created_at,
    };

    return reply.code(200).send(detail);
  });

  app.delete<{ Params: { sessionId: string } }>(
    '/api/sessions/:sessionId/events',
    async (req, reply) => {
      const info = ctx.db
        .prepare('DELETE FROM webhook_events WHERE session_id = ?')
        .run(req.params.sessionId);

      return reply.code(200).send({ deleted: info.changes });
    },
  );

  app.delete<{ Params: { eventId: string } }>('/api/events/:eventId', async (req, reply) => {
    const info = ctx.db
      .prepare('DELETE FROM webhook_events WHERE id = ?')
      .run(req.params.eventId);

    if (info.changes === 0) {
      return reply.code(404).send({ error: 'Event not found' });
    }

    return reply.code(200).send({ deleted: true });
  });

  app.get<{ Params: { sessionId: string } }>('/api/sessions/:sessionId/stream', (req, reply) => {
    ctx.sseHub.addClient(req.params.sessionId, reply);
  });
}
