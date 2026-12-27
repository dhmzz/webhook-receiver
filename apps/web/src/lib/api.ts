export type SignatureAlgo = 'sha256' | 'sha1';

export interface SessionConfig {
  id: string;
  webhookUrl: string;
  hasSecretKey: boolean;
  signatureHeader: string | null;
  signatureAlgo: SignatureAlgo;
  createdAt?: string | number;
  lastActiveAt?: string | number;
}

export interface EventSummary {
  id: string;
  sessionId: string;
  method: string;
  path: string;
  contentType: string | null;
  sizeBytes: number;
  signatureValid: boolean | number | null;
  sourceIp: string | null;
  preview: string;
  createdAt: string | number;
}

export interface EventListResponse {
  items: EventSummary[];
  total: number;
  hasMore: boolean;
}

export interface EventDetail {
  id: string;
  sessionId: string;
  method: string;
  path: string;
  query: Record<string, string | string[] | undefined>;
  headers: Record<string, string | string[] | undefined>;
  contentType: string | null;
  bodyEncoding: 'utf8' | 'base64';
  body: string;
  sizeBytes: number;
  signatureValid: boolean | number | null;
  sourceIp: string | null;
  createdAt: string | number;
}

export interface ReplayResponse {
  status: number;
  statusText: string;
  latencyMs: number;
  headers: Record<string, string | string[] | undefined>;
  bodySnippet: string;
  truncated: boolean;
}

export interface UpdateSessionPayload {
  secretKey?: string | null;
  signatureHeader?: string | null;
  signatureAlgo?: SignatureAlgo;
}

export interface HealthResponse {
  status: string;
  retentionHours?: number;
  purgeWorker?: string;
}

export const REDACTED_HEADERS = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'proxy-authorization',
]);

export function getApiBase(): string {
  const raw = process.env.NEXT_PUBLIC_API_BASE || 'http://localhost:4000';
  return raw.replace(/\/+$/, '');
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${getApiBase()}${path}`, {
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string; message?: string };
      if (data?.message) message = data.message;
      else if (data?.error) message = data.error;
    } catch {
      const text = await res.text().catch(() => '');
      if (text) message = text.slice(0, 200);
    }
    throw new ApiError(message, res.status);
  }

  return (await res.json()) as T;
}

export async function getHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>('/health');
}

export async function createSession(
  payload?: UpdateSessionPayload,
): Promise<SessionConfig> {
  return requestJson<SessionConfig>('/api/sessions', {
    method: 'POST',
    body: JSON.stringify(payload ?? {}),
  });
}

export async function getSession(sessionId: string): Promise<SessionConfig> {
  return requestJson<SessionConfig>(
    `/api/sessions/${encodeURIComponent(sessionId)}`,
  );
}

export async function updateSession(
  sessionId: string,
  payload: UpdateSessionPayload,
): Promise<SessionConfig> {
  return requestJson<SessionConfig>(
    `/api/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
}

export async function listEvents(
  sessionId: string,
  params?: { limit?: number; offset?: number; q?: string },
): Promise<EventListResponse> {
  const sp = new URLSearchParams();
  sp.set('limit', String(params?.limit ?? 100));
  sp.set('offset', String(params?.offset ?? 0));
  if (params?.q && params.q.trim().length > 0) {
    sp.set('q', params.q.trim());
  }
  return requestJson<EventListResponse>(
    `/api/sessions/${encodeURIComponent(sessionId)}/events?${sp.toString()}`,
  );
}

export async function getEvent(eventId: string): Promise<EventDetail> {
  return requestJson<EventDetail>(
    `/api/events/${encodeURIComponent(eventId)}`,
  );
}

export async function clearSessionEvents(
  sessionId: string,
): Promise<{ deleted: number }> {
  return requestJson<{ deleted: number }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/events`,
    { method: 'DELETE' },
  );
}

export async function deleteEvent(
  eventId: string,
): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/api/events/${encodeURIComponent(eventId)}`,
    { method: 'DELETE' },
  );
}

export async function replayEvent(
  eventId: string,
  payload: { targetUrl: string; forwardHeaders: boolean },
): Promise<ReplayResponse> {
  return requestJson<ReplayResponse>(
    `/api/events/${encodeURIComponent(eventId)}/replay`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export async function simulateWebhook(sessionId: string): Promise<void> {
  const sampleEvents = [
    {
      event: 'payment.succeeded',
      id: `evt_${Math.random().toString(36).slice(2, 10)}`,
      data: {
        amount: 4200,
        currency: 'usd',
        customer: 'cus_demo_01',
        status: 'paid',
      },
      livemode: false,
      created: Math.floor(Date.now() / 1000),
    },
    {
      event: 'invoice.updated',
      id: `evt_${Math.random().toString(36).slice(2, 10)}`,
      data: {
        amount: 8900,
        currency: 'usd',
        customer: 'cus_demo_01',
        status: 'open',
      },
      livemode: false,
      created: Math.floor(Date.now() / 1000),
    },
    {
      event: 'subscription.created',
      id: `evt_${Math.random().toString(36).slice(2, 10)}`,
      data: {
        plan: 'pro-monthly',
        seats: 5,
        customer: 'cus_demo_02',
        status: 'active',
      },
      livemode: false,
      created: Math.floor(Date.now() / 1000),
    },
  ];
  const body = sampleEvents[Math.floor(Math.random() * sampleEvents.length)];

  const res = await fetch(`${getApiBase()}/in/${encodeURIComponent(sessionId)}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-webhook-source': 'wh-catch-simulate',
      'x-delivery-id': `del_${Date.now().toString(36)}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new ApiError(`Simulate failed (${res.status})`, res.status);
  }
}

export function getStreamUrl(sessionId: string): string {
  return `${getApiBase()}/api/sessions/${encodeURIComponent(sessionId)}/stream`;
}

export function normalizeSignatureState(
  val: boolean | number | null | undefined,
): 'valid' | 'invalid' | null {
  if (val === true || val === 1) return 'valid';
  if (val === false || val === 0) return 'invalid';
  return null;
}

export function parseUtcDate(value: string | number): Date {
  if (typeof value === 'number') {
    return new Date(value);
  }
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(trimmed) && !trimmed.includes('T')) {
    return new Date(`${trimmed.replace(' ', 'T')}Z`);
  }
  return new Date(trimmed);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatRelativeTime(value: string | number, nowMs = Date.now()): string {
  const date = parseUtcDate(value);
  const ts = date.getTime();
  if (Number.isNaN(ts)) return '-';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 5) return 'now';
  if (diffSec < 60) return `${diffSec}s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d`;
}

export function formatTimestamp(value: string | number): string {
  const date = parseUtcDate(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}

export function formatQueryString(
  query: Record<string, string | string[] | undefined>,
): string {
  const params = new URLSearchParams();
  for (const [key, val] of Object.entries(query)) {
    if (val === undefined) continue;
    if (Array.isArray(val)) {
      for (const item of val) params.append(key, item);
    } else {
      params.append(key, val);
    }
  }
  const str = params.toString();
  return str ? `?${str}` : '';
}
