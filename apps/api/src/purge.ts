import type Database from 'better-sqlite3';
import type { AppConfig } from './config.js';

export interface PurgeResult {
  deletedEvents: number;
  deletedSessions: number;
  deletedBySession: Record<string, number>;
  durationMs: number;
}

export function runPurgeCycle(
  db: Database.Database,
  config: Pick<AppConfig, 'retentionHours' | 'inactiveSessionHours'>,
): PurgeResult {
  const start = Date.now();
  const retentionModifier = `-${config.retentionHours} hours`;
  const inactiveModifier = `-${config.inactiveSessionHours} hours`;

  const executePurge = db.transaction(() => {
    const grouped = db
      .prepare(
        `SELECT session_id, COUNT(*) AS count
         FROM webhook_events
         WHERE created_at < datetime('now', ?)
            OR session_id IN (SELECT id FROM sessions WHERE last_active_at < datetime('now', ?))
         GROUP BY session_id`,
      )
      .all(retentionModifier, inactiveModifier) as Array<{ session_id: string; count: number }>;

    const deletedBySession: Record<string, number> = {};
    let deletedEvents = 0;
    for (const row of grouped) {
      deletedBySession[row.session_id] = row.count;
      deletedEvents += row.count;
    }

    db.prepare(`DELETE FROM webhook_events WHERE created_at < datetime('now', ?)`).run(
      retentionModifier,
    );

    const sessionDeleteInfo = db
      .prepare(`DELETE FROM sessions WHERE last_active_at < datetime('now', ?)`)
      .run(inactiveModifier);

    return {
      deletedEvents,
      deletedSessions: sessionDeleteInfo.changes,
      deletedBySession,
    };
  });

  const { deletedEvents, deletedSessions, deletedBySession } = executePurge();

  if (deletedEvents > 0 || deletedSessions > 0) {
    db.pragma('wal_checkpoint(PASSIVE)');
  }

  const durationMs = Date.now() - start;
  console.log(`[PURGE] deletedEvents=${deletedEvents} deletedSessions=${deletedSessions} durationMs=${durationMs}`);

  return {
    deletedEvents,
    deletedSessions,
    deletedBySession,
    durationMs,
  };
}

export function startPurgeWorker(
  db: Database.Database,
  config: Pick<AppConfig, 'retentionHours' | 'inactiveSessionHours' | 'purgeIntervalMinutes'>,
  onPurged?: (result: PurgeResult) => void,
): { stop: () => void; runNow: () => PurgeResult } {
  const runNow = (): PurgeResult => {
    const result = runPurgeCycle(db, config);
    if ((result.deletedEvents > 0 || result.deletedSessions > 0) && onPurged) {
      onPurged(result);
    }
    return result;
  };

  // Run immediately once on startup
  runNow();

  const intervalMs = Math.max(1, Math.round(config.purgeIntervalMinutes * 60_000));
  const timer = setInterval(() => {
    try {
      runNow();
    } catch (err) {
      console.error('[PURGE] cycle failed', err);
    }
  }, intervalMs);
  timer.unref();

  return {
    stop: () => clearInterval(timer),
    runNow,
  };
}
