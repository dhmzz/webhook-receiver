'use client';

import { Search, X } from 'lucide-react';
import {
  formatBytes,
  formatRelativeTime,
  normalizeSignatureState,
  type EventSummary,
} from '@/lib/api';

interface EventFeedProps {
  events: EventSummary[];
  selectedEventId: string | null;
  searchQuery: string;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  onSearchChange: (value: string) => void;
  onSelectEvent: (eventId: string) => void;
  onLoadMore: () => void;
}

export function methodColorClass(method: string): string {
  switch (method.toUpperCase()) {
    case 'GET':
    case 'HEAD':
      return 'text-sky-400';
    case 'POST':
      return 'text-emerald-400';
    case 'PUT':
    case 'PATCH':
      return 'text-amber-400';
    case 'DELETE':
      return 'text-rose-400';
    default:
      return 'text-zinc-300';
  }
}

export function EventFeed({
  events,
  selectedEventId,
  searchQuery,
  loading,
  loadingMore,
  hasMore,
  onSearchChange,
  onSelectEvent,
  onLoadMore,
}: EventFeedProps) {
  return (
    <aside className="w-[320px] shrink-0 h-full min-h-0 flex flex-col bg-[#0a0a0d] border-r border-zinc-800">
      <div className="h-10 px-2.5 flex items-center gap-2 border-b border-zinc-800 shrink-0">
        <Search className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Filter method, path, body..."
          aria-label="Filter events"
          className="flex-1 min-w-0 bg-transparent text-xs font-mono text-zinc-200 placeholder:text-zinc-600 focus:outline-none"
        />
        {searchQuery.length > 0 && (
          <button
            type="button"
            onClick={() => onSearchChange('')}
            aria-label="Clear filter"
            className="text-zinc-500 hover:text-zinc-300 transition-colors"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        {loading && events.length === 0 ? (
          <div className="px-3 py-6 text-xs font-mono text-zinc-500 text-center">
            Loading events...
          </div>
        ) : events.length === 0 ? (
          <div className="px-4 py-8 text-center">
            <p className="text-xs text-zinc-400">
              {searchQuery.trim()
                ? 'No events match filter.'
                : 'Waiting for incoming requests.'}
            </p>
            {!searchQuery.trim() && (
              <p className="mt-1.5 text-[11px] font-mono text-zinc-600">
                POST to the session URL or click Simulate.
              </p>
            )}
          </div>
        ) : (
          <ul>
            {events.map((event) => {
              const isSelected = event.id === selectedEventId;
              const sigState = normalizeSignatureState(event.signatureValid);
              const previewText = event.preview?.trim() || event.path;

              return (
                <li key={event.id}>
                  <button
                    type="button"
                    onClick={() => onSelectEvent(event.id)}
                    className={`w-full text-left px-3 py-2.5 border-b border-zinc-800/70 border-l-2 transition-colors ${
                      isSelected
                        ? 'bg-zinc-900 border-l-emerald-500'
                        : 'bg-transparent border-l-transparent hover:bg-zinc-900/50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`font-semibold ${methodColorClass(event.method)}`}>
                          {event.method.toUpperCase()}
                        </span>
                        {sigState === 'valid' && (
                          <span className="text-emerald-400/90">sig:ok</span>
                        )}
                        {sigState === 'invalid' && (
                          <span className="text-rose-400/90">sig:fail</span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0 text-zinc-500 tabular-nums">
                        <span>{formatBytes(event.sizeBytes)}</span>
                        <span>{formatRelativeTime(event.createdAt)}</span>
                      </div>
                    </div>
                    <p className="mt-1 font-mono text-[11px] text-zinc-400 truncate">
                      {previewText}
                    </p>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {hasMore && (
          <div className="p-2 border-b border-zinc-800/70">
            <button
              type="button"
              onClick={onLoadMore}
              disabled={loadingMore}
              className="w-full h-7 text-[11px] font-mono text-zinc-400 hover:text-zinc-200 bg-zinc-900/60 hover:bg-zinc-900 border border-zinc-800 rounded transition-colors disabled:opacity-50"
            >
              {loadingMore ? 'Loading...' : 'Load older events'}
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
