import type { FastifyReply } from 'fastify';
import type { ServerResponse } from 'node:http';

const HEARTBEAT_INTERVAL_MS = 25_000;

interface SseClient {
  sessionId: string;
  res: ServerResponse;
  cleanup: () => void;
}

export class SseHub {
  private readonly clientsBySession = new Map<string, Set<SseClient>>();
  private readonly allowedOrigins: Set<string> | '*';
  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor(corsOrigin: string = '*') {
    if (corsOrigin === '*') {
      this.allowedOrigins = '*';
    } else {
      this.allowedOrigins = new Set(
        corsOrigin
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      );
    }
  }

  addClient(sessionId: string, reply: FastifyReply): void {
    const req = reply.request;
    const res = reply.raw;

    const headers: Record<string, string> = {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    };

    const origin = req.headers.origin;
    if (typeof origin === 'string' && origin.length > 0) {
      if (this.allowedOrigins === '*' || this.allowedOrigins.has(origin)) {
        headers['Access-Control-Allow-Origin'] = origin;
        headers['Vary'] = 'Origin';
      }
    }

    reply.hijack();
    res.writeHead(200, headers);
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    let removed = false;
    const client: SseClient = {
      sessionId,
      res,
      cleanup: () => {
        if (removed) return;
        removed = true;
        req.raw.off('close', client.cleanup);
        const set = this.clientsBySession.get(sessionId);
        if (set) {
          set.delete(client);
          if (set.size === 0) {
            this.clientsBySession.delete(sessionId);
          }
        }
        if (this.clientsBySession.size === 0) {
          this.stopHeartbeat();
        }
      },
    };

    let set = this.clientsBySession.get(sessionId);
    if (!set) {
      set = new Set<SseClient>();
      this.clientsBySession.set(sessionId, set);
    }
    set.add(client);

    req.raw.on('close', client.cleanup);
    this.ensureHeartbeat();
  }

  broadcast(sessionId: string, event: string, data: unknown): void {
    const set = this.clientsBySession.get(sessionId);
    if (!set || set.size === 0) return;

    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of Array.from(set)) {
      this.safeWrite(client, payload);
    }
  }

  closeAll(): void {
    this.stopHeartbeat();
    for (const set of Array.from(this.clientsBySession.values())) {
      for (const client of Array.from(set)) {
        client.cleanup();
        if (!client.res.destroyed && !client.res.writableEnded) {
          client.res.end();
        }
      }
    }
    this.clientsBySession.clear();
  }

  clientCount(sessionId?: string): number {
    if (sessionId !== undefined) {
      return this.clientsBySession.get(sessionId)?.size ?? 0;
    }
    let total = 0;
    for (const set of this.clientsBySession.values()) {
      total += set.size;
    }
    return total;
  }

  private safeWrite(client: SseClient, chunk: string): void {
    if (client.res.destroyed || client.res.writableEnded) {
      client.cleanup();
      return;
    }
    try {
      client.res.write(chunk);
    } catch {
      client.cleanup();
    }
  }

  private ensureHeartbeat(): void {
    if (this.heartbeatTimer !== null) return;
    this.heartbeatTimer = setInterval(() => {
      for (const set of Array.from(this.clientsBySession.values())) {
        for (const client of Array.from(set)) {
          this.safeWrite(client, ': ping\n\n');
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }
}
