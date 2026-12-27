import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import type Database from 'better-sqlite3';
import { loadConfig, type AppConfig } from './config.js';
import { initDatabase } from './db.js';
import { registerIngestRoutes } from './routes/ingest.js';

export interface BuildAppOptions {
  config?: Partial<AppConfig>;
  logger?: boolean;
}

export interface BuiltApp {
  app: FastifyInstance;
  db: Database.Database;
  config: AppConfig;
}

export async function buildApp(options: BuildAppOptions = {}): Promise<BuiltApp> {
  const config = loadConfig(options.config);
  const db = initDatabase(config.sqlitePath);

  const app = Fastify({
    logger: options.logger ?? config.nodeEnv !== 'test',
    bodyLimit: config.maxBodyBytes,
    trustProxy: true,
  });

  await app.register(cors, {
    origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',').map((s) => s.trim()),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'],
  });

  // Raw-first ingestion: remove default JSON/text parsers so invalid JSON or arbitrary
  // Content-Types are always captured as exact raw Buffers without 400 rejection.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, body);
  });

  app.get('/health', async () => ({ status: 'ok' }));

  await registerIngestRoutes(app, { db, config });

  app.addHook('onClose', async () => {
    db.close();
  });

  return { app, db, config };
}
