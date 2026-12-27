import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { initDatabase } from './db.js';
import { runPurgeCycle, startPurgeWorker, type PurgeResult } from './purge.js';

describe('M2 — Auto-purge worker', () => {
  let tmpDir: string;
  let db: Database.Database;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-m2-'));
    db = initDatabase(path.join(tmpDir, 'test.sqlite'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function insertSession(id: string, lastActiveOffset: string): void {
    db.prepare(
      `INSERT INTO sessions (id, created_at, last_active_at)
       VALUES (?, datetime('now', ?), datetime('now', ?))`,
    ).run(id, lastActiveOffset, lastActiveOffset);
  }

  function insertEvent(id: string, sessionId: string, createdOffset: string): void {
    db.prepare(
      `INSERT INTO webhook_events (id, session_id, method, path, query_json, headers_json, content_type, raw_body, size_bytes, created_at)
       VALUES (?, ?, 'POST', '/in/' || ?, '{}', '{}', 'application/json', ?, 2, datetime('now', ?))`,
    ).run(id, sessionId, sessionId, Buffer.from('{}'), createdOffset);
  }

  it('deletes expired events and inactive sessions while keeping fresh records', () => {
    insertSession('sess_active', '-1 hours');
    insertSession('sess_inactive', '-200 hours');

    insertEvent('evt_old_1', 'sess_active', '-26 hours');
    insertEvent('evt_old_2', 'sess_active', '-30 hours');
    insertEvent('evt_fresh', 'sess_active', '-2 hours');
    insertEvent('evt_inactive_old', 'sess_inactive', '-200 hours');

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const result = runPurgeCycle(db, {
      retentionHours: 24,
      inactiveSessionHours: 168,
    });

    expect(result.deletedEvents).toBe(3);
    expect(result.deletedSessions).toBe(1);
    expect(result.deletedBySession).toEqual({
      sess_active: 2,
      sess_inactive: 1,
    });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);

    const remainingSessions = db.prepare('SELECT id FROM sessions').all() as Array<{ id: string }>;
    expect(remainingSessions.map((r) => r.id)).toEqual(['sess_active']);

    const remainingEvents = db.prepare('SELECT id FROM webhook_events').all() as Array<{ id: string }>;
    expect(remainingEvents.map((r) => r.id)).toEqual(['evt_fresh']);

    expect(logSpy).toHaveBeenCalledTimes(1);
    const logMsg = String(logSpy.mock.calls[0]?.[0] ?? '');
    expect(logMsg).toMatch(/^\[PURGE\] deletedEvents=3 deletedSessions=1 durationMs=\d+/);
  });

  it('counts cascaded events deleted when an inactive session is purged even if events are newer than retentionHours', () => {
    insertSession('sess_stale_parent', '-200 hours');
    insertEvent('evt_fresh_in_stale', 'sess_stale_parent', '-1 hours');
    insertEvent('evt_old_in_stale', 'sess_stale_parent', '-30 hours');

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const result = runPurgeCycle(db, {
      retentionHours: 24,
      inactiveSessionHours: 168,
    });

    expect(result.deletedSessions).toBe(1);
    expect(result.deletedEvents).toBe(2);
    expect(result.deletedBySession).toEqual({ sess_stale_parent: 2 });

    const remainingEvents = db.prepare('SELECT id FROM webhook_events').all();
    expect(remainingEvents).toEqual([]);

    const logMsg = String(logSpy.mock.calls[0]?.[0] ?? '');
    expect(logMsg).toMatch(/^\[PURGE\] deletedEvents=2 deletedSessions=1 durationMs=\d+/);
  });

  it('skips WAL checkpoint when nothing is deleted', () => {
    insertSession('sess_fresh', '-1 hours');
    insertEvent('evt_fresh', 'sess_fresh', '-1 hours');

    const pragmaSpy = vi.spyOn(db, 'pragma');
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const result = runPurgeCycle(db, {
      retentionHours: 24,
      inactiveSessionHours: 168,
    });

    expect(result).toMatchObject({
      deletedEvents: 0,
      deletedSessions: 0,
      deletedBySession: {},
    });
    expect(pragmaSpy).not.toHaveBeenCalledWith('wal_checkpoint(PASSIVE)');
    expect(logSpy).toHaveBeenCalledWith(expect.stringMatching(/^\[PURGE\] deletedEvents=0 deletedSessions=0 durationMs=\d+/));
  });

  it('runs WAL passive checkpoint when rows are deleted', () => {
    insertSession('sess_old', '-2 hours');
    insertEvent('evt_old', 'sess_old', '-25 hours');

    const pragmaSpy = vi.spyOn(db, 'pragma');
    vi.spyOn(console, 'log').mockImplementation(() => {});

    runPurgeCycle(db, {
      retentionHours: 24,
      inactiveSessionHours: 168,
    });

    expect(pragmaSpy).toHaveBeenCalledWith('wal_checkpoint(PASSIVE)');
  });

  it('supports startPurgeWorker startup run, onPurged callback, runNow, and stop', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const purged: PurgeResult[] = [];

    insertSession('sess_a', '-1 hours');
    insertEvent('evt_exp_1', 'sess_a', '-48 hours');

    const worker = startPurgeWorker(
      db,
      {
        retentionHours: 24,
        inactiveSessionHours: 168,
        purgeIntervalMinutes: 60,
      },
      (result) => purged.push(result),
    );

    try {
      expect(purged).toHaveLength(1);
      expect(purged[0]?.deletedEvents).toBe(1);
      expect(purged[0]?.deletedBySession).toEqual({ sess_a: 1 });

      // Running again with nothing expired should not invoke onPurged
      const second = worker.runNow();
      expect(second.deletedEvents).toBe(0);
      expect(second.deletedSessions).toBe(0);
      expect(purged).toHaveLength(1);

      // Adding a newly expired event triggers onPurged on runNow
      insertEvent('evt_exp_2', 'sess_a', '-30 hours');
      const third = worker.runNow();
      expect(third.deletedEvents).toBe(1);
      expect(purged).toHaveLength(2);
    } finally {
      worker.stop();
    }
  });
});
