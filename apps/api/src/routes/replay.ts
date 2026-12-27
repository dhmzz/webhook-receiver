import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import type dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { WebhookEventRow } from '../db.js';
import { redactHeaders } from '../crypto.js';
import {
  SsrfBlockedError,
  validateReplayTarget,
  type DnsLookupFn,
} from '../ssrf.js';
import { safeParseJsonObject } from '../utils.js';

export const MAX_REPLAY_SNIPPET_BYTES = 64 * 1024;

export const HOP_BY_HOP_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

export interface ReplayContext {
  db: Database.Database;
  config: AppConfig;
  dnsLookup?: DnsLookupFn;
}

const replayBodySchema = z.object({
  targetUrl: z.string().min(1),
  forwardHeaders: z.boolean().default(false),
});

interface ReplayResult {
  status: number;
  statusText: string;
  latencyMs: number;
  headers: Record<string, string | string[]>;
  bodySnippet: string;
  truncated: boolean;
}

class ReplayTimeoutError extends Error {
  constructor() {
    super('Replay target timed out');
    this.name = 'ReplayTimeoutError';
  }
}

function extractConnectionTokens(headers: Record<string, string | string[] | undefined>): Set<string> {
  const tokens = new Set<string>();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== 'connection' || value === undefined) continue;
    const raw = Array.isArray(value) ? value.join(',') : value;
    for (const part of raw.split(',')) {
      const trimmed = part.trim().toLowerCase();
      if (trimmed) tokens.add(trimmed);
    }
  }
  return tokens;
}

function findHeaderKey(
  headers: Record<string, unknown>,
  targetLower: string,
): string | undefined {
  return Object.keys(headers).find((k) => k.toLowerCase() === targetLower);
}

function buildOutgoingHeaders(
  row: WebhookEventRow,
  targetUrl: URL,
  forwardHeaders: boolean,
  bodyBuffer: Buffer | null,
): http.OutgoingHttpHeaders {
  const rawHeaders = safeParseJsonObject(row.headers_json) as Record<
    string,
    string | string[] | undefined
  >;
  const dynamicHopByHop = extractConnectionTokens(rawHeaders);
  const outgoing: http.OutgoingHttpHeaders = {};

  if (forwardHeaders) {
    for (const [key, value] of Object.entries(rawHeaders)) {
      if (value === undefined) continue;
      if (key.startsWith(':')) continue;
      const lower = key.toLowerCase();
      if (HOP_BY_HOP_HEADERS.has(lower) || dynamicHopByHop.has(lower)) continue;
      outgoing[key] = value;
    }
  }

  // Always forward content-type if present, even when forwardHeaders is false.
  const existingCtKey = findHeaderKey(outgoing, 'content-type');
  if (!existingCtKey) {
    const rawCtKey = findHeaderKey(rawHeaders, 'content-type');
    const ctValue = rawCtKey ? rawHeaders[rawCtKey] : row.content_type ?? undefined;
    const ctString = Array.isArray(ctValue) ? ctValue[0] : ctValue;
    if (ctString) {
      outgoing['content-type'] = ctString;
    }
  }

  outgoing.host = targetUrl.host;

  if (bodyBuffer && bodyBuffer.byteLength > 0) {
    outgoing['content-length'] = String(bodyBuffer.byteLength);
  }

  return outgoing;
}

function executeReplayRequest(
  target: { url: URL; pinnedAddress: string; family: 4 | 6 },
  method: string,
  headers: http.OutgoingHttpHeaders,
  bodyBuffer: Buffer | null,
  timeoutMs: number,
): Promise<ReplayResult> {
  const isHttps = target.url.protocol === 'https:';
  const transport = isHttps ? https : http;
  const hostname = target.url.hostname.replace(/^\[|\]$/g, '');
  const port = target.url.port ? Number(target.url.port) : isHttps ? 443 : 80;
  const pathWithQuery = `${target.url.pathname}${target.url.search}`;
  const startedAt = performance.now();

  const pinnedLookup: NonNullable<http.RequestOptions['lookup']> = (_host, options, callback) => {
    if (typeof options === 'object' && options !== null && options.all) {
      (callback as (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void)(null, [
        { address: target.pinnedAddress, family: target.family },
      ]);
      return;
    }
    (callback as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(
      null,
      target.pinnedAddress,
      target.family,
    );
  };

  return new Promise<ReplayResult>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const finish = (
      res: http.IncomingMessage,
      chunks: Buffer[],
      truncated: boolean,
    ) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        status: res.statusCode ?? 0,
        statusText: res.statusMessage ?? '',
        latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
        headers: redactHeaders(res.headers),
        bodySnippet: Buffer.concat(chunks).toString('utf8'),
        truncated,
      });
    };

    const reqOptions: https.RequestOptions = {
      protocol: target.url.protocol,
      hostname,
      port,
      method,
      path: pathWithQuery,
      headers,
      agent: false,
      lookup: pinnedLookup,
      timeout: timeoutMs,
      ...(isHttps && !net.isIP(hostname) ? { servername: hostname } : {}),
    };

    let activeRes: http.IncomingMessage | null = null;
    const chunks: Buffer[] = [];

    const req = transport.request(reqOptions, (res) => {
      activeRes = res;
      let totalRead = 0;

      res.on('data', (chunk: Buffer) => {
        if (settled) return;
        const remaining = MAX_REPLAY_SNIPPET_BYTES - totalRead;
        if (remaining <= 0) {
          finish(res, chunks, true);
          res.destroy();
          return;
        }
        if (chunk.byteLength > remaining) {
          chunks.push(chunk.subarray(0, remaining));
          totalRead += remaining;
          finish(res, chunks, true);
          res.destroy();
          return;
        }
        chunks.push(chunk);
        totalRead += chunk.byteLength;
      });

      res.on('end', () => {
        finish(res, chunks, false);
      });

      res.on('close', () => {
        finish(res, chunks, !res.complete);
      });

      res.on('error', (err) => {
        if (err instanceof ReplayTimeoutError) {
          fail(err);
        } else {
          finish(res, chunks, true);
        }
      });
    });

    timer = setTimeout(() => {
      req.destroy(new ReplayTimeoutError());
    }, timeoutMs);
    timer.unref();

    req.on('timeout', () => {
      req.destroy(new ReplayTimeoutError());
    });

    req.on('error', (err) => {
      if (activeRes && !(err instanceof ReplayTimeoutError)) {
        finish(activeRes, chunks, true);
      } else {
        fail(err);
      }
    });

    if (bodyBuffer && bodyBuffer.byteLength > 0) {
      req.write(bodyBuffer);
    }
    req.end();
  });
}

export async function registerReplayRoutes(
  app: FastifyInstance,
  ctx: ReplayContext,
): Promise<void> {
  app.post<{ Params: { eventId: string } }>('/api/events/:eventId/replay', async (request, reply) => {
    const parsed = replayBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid request body',
      });
    }

    const row = ctx.db
      .prepare('SELECT * FROM webhook_events WHERE id = ?')
      .get(request.params.eventId) as WebhookEventRow | undefined;
    if (!row) {
      return reply.code(404).send({ error: 'Event not found' });
    }

    let target: { url: URL; pinnedAddress: string; family: 4 | 6 };
    try {
      target = await validateReplayTarget(parsed.data.targetUrl, {
        allowPrivateReplay: ctx.config.allowPrivateReplay,
        dnsLookup: ctx.dnsLookup,
      });
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        return reply.code(403).send({ error: err.message });
      }
      const message = err instanceof Error ? err.message : 'Invalid target URL';
      return reply.code(400).send({ error: message });
    }

    const method = row.method.toUpperCase();
    const omitBody = method === 'GET' || method === 'HEAD';
    const bodyBuffer = omitBody
      ? null
      : Buffer.isBuffer(row.raw_body)
        ? row.raw_body
        : Buffer.from(row.raw_body);

    const outgoingHeaders = buildOutgoingHeaders(
      row,
      target.url,
      parsed.data.forwardHeaders,
      bodyBuffer,
    );

    try {
      const result = await executeReplayRequest(
        target,
        method,
        outgoingHeaders,
        bodyBuffer,
        ctx.config.replayTimeoutMs,
      );
      return reply.code(200).send(result);
    } catch (err) {
      if (err instanceof ReplayTimeoutError) {
        return reply.code(504).send({ error: 'Replay target timed out' });
      }
      const message = err instanceof Error ? err.message : 'Replay request failed';
      return reply.code(502).send({ error: message });
    }
  });
}
