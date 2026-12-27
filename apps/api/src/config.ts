import { z } from 'zod';

const envBoolean = z.preprocess((val) => {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const lower = val.trim().toLowerCase();
    if (lower === 'true' || lower === '1') return true;
    if (lower === 'false' || lower === '0' || lower === '') return false;
  }
  return false;
}, z.boolean());

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().max(65535).default(4000),
  HOST: z.string().min(1).default('0.0.0.0'),
  CORS_ORIGIN: z.string().min(1).default('http://localhost:3000'),
  PUBLIC_BASE_URL: z.string().url().default('http://localhost:4000'),
  SQLITE_PATH: z.string().min(1).default('./data/webhook.sqlite'),
  RETENTION_HOURS: z.coerce.number().positive().default(24),
  INACTIVE_SESSION_HOURS: z.coerce.number().positive().default(168),
  PURGE_INTERVAL_MINUTES: z.coerce.number().positive().default(15),
  MAX_BODY_BYTES: z.coerce.number().int().positive().default(1048576),
  REPLAY_TIMEOUT_MS: z.coerce.number().int().positive().default(8000),
  ALLOW_PRIVATE_REPLAY: envBoolean.default(false),
  RATE_LIMIT_MAX: z.coerce.number().int().min(0).default(0),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60000),
});

export interface AppConfig {
  nodeEnv: 'development' | 'production' | 'test';
  port: number;
  host: string;
  corsOrigin: string;
  publicBaseUrl: string;
  sqlitePath: string;
  retentionHours: number;
  inactiveSessionHours: number;
  purgeIntervalMinutes: number;
  maxBodyBytes: number;
  replayTimeoutMs: number;
  allowPrivateReplay: boolean;
  rateLimitMax: number;
  rateLimitWindowMs: number;
}

export function loadConfig(overrides: Partial<AppConfig> = {}, env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.parse(env);
  return {
    nodeEnv: overrides.nodeEnv ?? parsed.NODE_ENV,
    port: overrides.port ?? parsed.PORT,
    host: overrides.host ?? parsed.HOST,
    corsOrigin: overrides.corsOrigin ?? parsed.CORS_ORIGIN,
    publicBaseUrl: (overrides.publicBaseUrl ?? parsed.PUBLIC_BASE_URL).replace(/\/+$/, ''),
    sqlitePath: overrides.sqlitePath ?? parsed.SQLITE_PATH,
    retentionHours: overrides.retentionHours ?? parsed.RETENTION_HOURS,
    inactiveSessionHours: overrides.inactiveSessionHours ?? parsed.INACTIVE_SESSION_HOURS,
    purgeIntervalMinutes: overrides.purgeIntervalMinutes ?? parsed.PURGE_INTERVAL_MINUTES,
    maxBodyBytes: overrides.maxBodyBytes ?? parsed.MAX_BODY_BYTES,
    replayTimeoutMs: overrides.replayTimeoutMs ?? parsed.REPLAY_TIMEOUT_MS,
    allowPrivateReplay: overrides.allowPrivateReplay ?? parsed.ALLOW_PRIVATE_REPLAY,
    rateLimitMax: overrides.rateLimitMax ?? parsed.RATE_LIMIT_MAX,
    rateLimitWindowMs: overrides.rateLimitWindowMs ?? parsed.RATE_LIMIT_WINDOW_MS,
  };
}
