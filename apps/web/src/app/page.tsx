'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  clearSessionEvents,
  createSession,
  deleteEvent,
  getEvent,
  getSession,
  getStreamUrl,
  listEvents,
  simulateWebhook,
  type EventDetail,
  type EventSummary,
  type SessionConfig,
} from '@/lib/api';
import { EventFeed } from '@/components/EventFeed';
import { Inspector, type InspectorTab } from '@/components/Inspector';
import { ReplayModal } from '@/components/ReplayModal';
import { SettingsDrawer } from '@/components/SettingsDrawer';
import { Topbar, type SseStatus } from '@/components/Topbar';

const STORAGE_KEY = 'wh_session_id';
const PAGE_LIMIT = 100;

function persistSessionId(id: string) {
  try {
    window.localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Ignore storage quota or privacy mode errors.
  }
  const url = new URL(window.location.href);
  url.searchParams.set('s', id);
  window.history.replaceState({}, '', url.toString());
}

function eventMatchesQuery(event: EventSummary, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  return (
    event.method.toLowerCase().includes(needle) ||
    event.path.toLowerCase().includes(needle) ||
    (event.preview ?? '').toLowerCase().includes(needle)
  );
}

export default function HomePage() {
  const [session, setSession] = useState<SessionConfig | null>(null);
  const [events, setEvents] = useState<EventSummary[]>([]);
  const [totalEvents, setTotalEvents] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');

  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<EventDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [previousDetail, setPreviousDetail] = useState<EventDetail | null>(null);
  const [loadingPrev, setLoadingPrev] = useState(false);
  const [prevError, setPrevError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<InspectorTab>('body');
  const [sseStatus, setSseStatus] = useState<SseStatus>('offline');
  const [simulating, setSimulating] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [replayOpen, setReplayOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const detailCacheRef = useRef<Map<string, EventDetail>>(new Map());
  const debouncedQueryRef = useRef('');
  debouncedQueryRef.current = debouncedQuery;

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    window.setTimeout(() => {
      setNotice((curr) => (curr === message ? null : curr));
    }, 4000);
  }, []);

  // Debounce search filter
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Bootstrap session from ?s= or localStorage, else create new session
  useEffect(() => {
    let cancelled = false;

    async function initSession() {
      const params = new URLSearchParams(window.location.search);
      const fromUrl = params.get('s')?.trim();
      let fromStorage: string | null = null;
      try {
        fromStorage = window.localStorage.getItem(STORAGE_KEY)?.trim() || null;
      } catch {
        fromStorage = null;
      }

      const candidate = fromUrl || fromStorage;
      if (candidate) {
        try {
          const existing = await getSession(candidate);
          if (cancelled) return;
          persistSessionId(existing.id);
          setSession(existing);
          return;
        } catch (err) {
          if (!(err instanceof ApiError && err.status === 404)) {
            if (!cancelled) {
              showNotice(
                err instanceof Error
                  ? `Could not restore session: ${err.message}`
                  : 'Could not restore session.',
              );
            }
          }
        }
      }

      try {
        const created = await createSession();
        if (cancelled) return;
        persistSessionId(created.id);
        setSession(created);
      } catch (err) {
        if (!cancelled) {
          setLoadingList(false);
          showNotice(
            err instanceof Error
              ? `API unavailable: ${err.message}`
              : 'Could not initialize session.',
          );
        }
      }
    }

    void initSession();
    return () => {
      cancelled = true;
    };
  }, [showNotice]);

  // Load event list whenever session or debouncedQuery changes
  const fetchEvents = useCallback(
    async (sessionId: string, q: string, offset = 0, append = false) => {
      if (append) setLoadingMore(true);
      else setLoadingList(true);

      try {
        const res = await listEvents(sessionId, {
          limit: PAGE_LIMIT,
          offset,
          q,
        });
        setTotalEvents(res.total);
        setHasMore(res.hasMore);
        setEvents((prev) => {
          if (!append) return res.items;
          const seen = new Set(prev.map((e) => e.id));
          return [...prev, ...res.items.filter((e) => !seen.has(e.id))];
        });
        if (!append) {
          setSelectedEventId((curr) => {
            if (curr && res.items.some((e) => e.id === curr)) return curr;
            return res.items[0]?.id ?? null;
          });
        }
      } catch (err) {
        showNotice(
          err instanceof Error ? `Failed to load events: ${err.message}` : 'Failed to load events.',
        );
      } finally {
        setLoadingList(false);
        setLoadingMore(false);
      }
    },
    [showNotice],
  );

  useEffect(() => {
    if (!session?.id) return;
    void fetchEvents(session.id, debouncedQuery, 0, false);
  }, [session?.id, debouncedQuery, fetchEvents]);

  // Subscribe to SSE live stream for active session
  useEffect(() => {
    if (!session?.id) {
      setSseStatus('offline');
      return;
    }

    setSseStatus('reconnecting');
    const es = new EventSource(getStreamUrl(session.id));

    es.onopen = () => {
      setSseStatus('connected');
    };

    es.onerror = () => {
      setSseStatus(es.readyState === EventSource.CLOSED ? 'offline' : 'reconnecting');
    };

    const handleWebhookReceived = (rawEvent: MessageEvent<string>) => {
      try {
        const incoming = JSON.parse(rawEvent.data) as EventSummary;
        if (!incoming?.id) return;
        const activeFilter = debouncedQueryRef.current;
        const matches = eventMatchesQuery(incoming, activeFilter);

        setEvents((prev) => {
          if (prev.some((e) => e.id === incoming.id)) return prev;
          if (!matches) return prev;
          return [incoming, ...prev];
        });
        if (matches) {
          setTotalEvents((t) => t + 1);
          setSelectedEventId((curr) => curr ?? incoming.id);
        }
      } catch {
        // Ignore malformed SSE payload.
      }
    };

    const handlePurged = () => {
      detailCacheRef.current.clear();
      void fetchEvents(session.id, debouncedQueryRef.current, 0, false);
    };

    es.addEventListener('webhook.received', handleWebhookReceived as EventListener);
    es.addEventListener('events.purged', handlePurged as EventListener);

    return () => {
      es.removeEventListener('webhook.received', handleWebhookReceived as EventListener);
      es.removeEventListener('events.purged', handlePurged as EventListener);
      es.close();
    };
  }, [session?.id, fetchEvents]);

  // Determine immediately older event in the feed list for Diff vs Prev
  const previousSummary = useMemo(() => {
    if (!selectedEventId) return null;
    const idx = events.findIndex((e) => e.id === selectedEventId);
    if (idx === -1 || idx + 1 >= events.length) return null;
    return events[idx + 1] ?? null;
  }, [events, selectedEventId]);

  // Load selected event full detail (with cache)
  useEffect(() => {
    if (!selectedEventId) {
      setSelectedDetail(null);
      setDetailError(null);
      setLoadingDetail(false);
      return;
    }

    const cached = detailCacheRef.current.get(selectedEventId);
    if (cached) {
      setSelectedDetail(cached);
      setDetailError(null);
      setLoadingDetail(false);
      return;
    }

    let cancelled = false;
    setLoadingDetail(true);
    setDetailError(null);

    getEvent(selectedEventId)
      .then((detail) => {
        detailCacheRef.current.set(detail.id, detail);
        if (!cancelled) setSelectedDetail(detail);
      })
      .catch((err) => {
        if (!cancelled) {
          setSelectedDetail(null);
          setDetailError(err instanceof Error ? err.message : 'Unable to fetch event.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedEventId]);

  // Load previous event detail when Diff tab is active
  useEffect(() => {
    if (activeTab !== 'diff' || !previousSummary) {
      setPreviousDetail(null);
      setPrevError(null);
      setLoadingPrev(false);
      return;
    }

    const cached = detailCacheRef.current.get(previousSummary.id);
    if (cached) {
      setPreviousDetail(cached);
      setPrevError(null);
      setLoadingPrev(false);
      return;
    }

    let cancelled = false;
    setLoadingPrev(true);
    setPrevError(null);

    getEvent(previousSummary.id)
      .then((detail) => {
        detailCacheRef.current.set(detail.id, detail);
        if (!cancelled) setPreviousDetail(detail);
      })
      .catch((err) => {
        if (!cancelled) {
          setPreviousDetail(null);
          setPrevError(err instanceof Error ? err.message : 'Unable to fetch previous event.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPrev(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab, previousSummary]);

  async function handleSimulate() {
    if (!session?.id) return;
    setSimulating(true);
    try {
      await simulateWebhook(session.id);
      if (sseStatus !== 'connected') {
        await fetchEvents(session.id, debouncedQuery, 0, false);
      }
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Failed to simulate webhook.');
    } finally {
      setSimulating(false);
    }
  }

  async function handleClearAll() {
    if (!session?.id || events.length === 0) return;
    setClearing(true);
    try {
      await clearSessionEvents(session.id);
      detailCacheRef.current.clear();
      setEvents([]);
      setTotalEvents(0);
      setHasMore(false);
      setSelectedEventId(null);
      setSelectedDetail(null);
      setPreviousDetail(null);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Failed to clear events.');
    } finally {
      setClearing(false);
    }
  }

  async function handleDeleteSelected() {
    if (!selectedEventId) return;
    const idToDelete = selectedEventId;
    setDeletingId(idToDelete);
    try {
      await deleteEvent(idToDelete);
      detailCacheRef.current.delete(idToDelete);
      const idx = events.findIndex((e) => e.id === idToDelete);
      const nextList = events.filter((e) => e.id !== idToDelete);
      const nextSelected =
        nextList[idx]?.id ?? nextList[idx - 1]?.id ?? nextList[0]?.id ?? null;
      setEvents(nextList);
      setSelectedEventId(nextSelected);
      setTotalEvents((t) => Math.max(0, t - 1));
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Failed to delete event.');
    } finally {
      setDeletingId(null);
    }
  }

  async function handleCreateNewSession() {
    const created = await createSession();
    detailCacheRef.current.clear();
    persistSessionId(created.id);
    setEvents([]);
    setTotalEvents(0);
    setHasMore(false);
    setSearchInput('');
    setDebouncedQuery('');
    setSelectedEventId(null);
    setSelectedDetail(null);
    setPreviousDetail(null);
    setSession(created);
  }

  return (
    <main className="h-screen w-screen overflow-hidden grid grid-rows-[48px_1fr_28px] bg-zinc-950 text-zinc-200">
      <Topbar
        webhookUrl={session?.webhookUrl ?? null}
        sseStatus={sseStatus}
        eventCount={totalEvents}
        simulating={simulating}
        clearing={clearing}
        hasSecretKey={Boolean(session?.hasSecretKey)}
        onSimulate={handleSimulate}
        onClear={handleClearAll}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <div className="min-h-0 min-w-0 flex overflow-hidden relative">
        <EventFeed
          events={events}
          selectedEventId={selectedEventId}
          searchQuery={searchInput}
          loading={loadingList}
          loadingMore={loadingMore}
          hasMore={hasMore}
          onSearchChange={setSearchInput}
          onSelectEvent={setSelectedEventId}
          onLoadMore={() => {
            if (session?.id && hasMore && !loadingMore) {
              void fetchEvents(session.id, debouncedQuery, events.length, true);
            }
          }}
        />

        <Inspector
          event={selectedDetail}
          loading={loadingDetail}
          error={detailError}
          activeTab={activeTab}
          onTabChange={setActiveTab}
          previousEvent={previousDetail}
          hasPreviousEvent={previousSummary !== null}
          loadingPrevious={loadingPrev}
          previousError={prevError}
          onCopyCurlFailed={showNotice}
          onOpenReplay={() => setReplayOpen(true)}
          onDelete={handleDeleteSelected}
          deleting={deletingId !== null && deletingId === selectedEventId}
        />

        {notice && (
          <div className="absolute bottom-3 right-3 z-40 px-3 py-1.5 bg-zinc-900 border border-rose-500/40 rounded font-mono text-[11px] text-rose-300 shadow-lg">
            {notice}
          </div>
        )}
      </div>

      <footer className="h-7 px-3 bg-[#0c0c0f] border-t border-zinc-800 flex items-center justify-between font-mono text-[11px] text-zinc-500 select-none">
        <div className="flex items-center gap-4">
          <span>Auto-purge: 24h</span>
          <span className="tabular-nums">
            {totalEvents} {totalEvents === 1 ? 'event' : 'events'}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span>SSE: {sseStatus}</span>
        </div>
      </footer>

      {replayOpen && selectedDetail && (
        <ReplayModal event={selectedDetail} onClose={() => setReplayOpen(false)} />
      )}

      {settingsOpen && session && (
        <SettingsDrawer
          session={session}
          onClose={() => setSettingsOpen(false)}
          onSessionUpdated={setSession}
          onCreateNewSession={handleCreateNewSession}
        />
      )}
    </main>
  );
}
