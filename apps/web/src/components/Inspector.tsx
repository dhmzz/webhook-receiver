'use client';

import { Check, Copy, Send, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  formatBytes,
  formatQueryString,
  formatTimestamp,
  normalizeSignatureState,
  REDACTED_HEADERS,
  type EventDetail,
} from '@/lib/api';
import { buildCurlCommand } from '@/lib/curl';
import { BodyViewer } from './BodyViewer';
import { DiffViewer } from './DiffViewer';
import { methodColorClass } from './EventFeed';

export type InspectorTab = 'body' | 'headers' | 'raw' | 'diff';

interface InspectorProps {
  event: EventDetail | null;
  loading: boolean;
  error: string | null;
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  previousEvent: EventDetail | null;
  hasPreviousEvent: boolean;
  diffDisabledByFilter?: boolean;
  loadingPrevious: boolean;
  previousError: string | null;
  onCopyCurlFailed: (msg: string) => void;
  onOpenReplay: () => void;
  onDelete: () => void;
  deleting: boolean;
}

const TABS: Array<{ id: InspectorTab; label: string }> = [
  { id: 'body', label: 'Body' },
  { id: 'headers', label: 'Headers' },
  { id: 'raw', label: 'Raw' },
  { id: 'diff', label: 'Diff vs Prev' },
];

export function Inspector({
  event,
  loading,
  error,
  activeTab,
  onTabChange,
  previousEvent,
  hasPreviousEvent,
  diffDisabledByFilter = false,
  loadingPrevious,
  previousError,
  onCopyCurlFailed,
  onOpenReplay,
  onDelete,
  deleting,
}: InspectorProps) {
  const [copiedCurl, setCopiedCurl] = useState(false);

  useEffect(() => {
    setCopiedCurl(false);
  }, [event?.id]);

  const queryString = useMemo(
    () => (event ? formatQueryString(event.query ?? {}) : ''),
    [event],
  );

  const queryEntries = useMemo(() => {
    if (!event?.query) return [];
    const rows: Array<[string, string]> = [];
    for (const [k, v] of Object.entries(event.query)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) {
        for (const item of v) rows.push([k, item]);
      } else {
        rows.push([k, v]);
      }
    }
    return rows;
  }, [event]);

  const headerEntries = useMemo(() => {
    if (!event?.headers) return [];
    return Object.entries(event.headers).filter(
      (entry): entry is [string, string | string[]] => entry[1] !== undefined,
    );
  }, [event]);

  const rawHttpText = useMemo(() => {
    if (!event) return '';
    const lines: string[] = [
      `${event.method.toUpperCase()} ${event.path}${queryString} HTTP/1.1`,
    ];
    for (const [k, v] of headerEntries) {
      if (Array.isArray(v)) {
        for (const item of v) lines.push(`${k}: ${item}`);
      } else {
        lines.push(`${k}: ${v}`);
      }
    }
    lines.push('');
    if (event.bodyEncoding === 'base64') {
      lines.push(`[binary payload: ${event.sizeBytes} bytes, base64 encoded]`);
      lines.push(event.body);
    } else if (event.body.length > 0) {
      lines.push(event.body);
    }
    return lines.join('\n');
  }, [event, headerEntries, queryString]);

  async function handleCopyCurl() {
    if (!event) return;
    try {
      const cmd = buildCurlCommand(event);
      await navigator.clipboard.writeText(cmd);
      setCopiedCurl(true);
      window.setTimeout(() => setCopiedCurl(false), 1500);
    } catch {
      onCopyCurlFailed('Could not write cURL command to clipboard.');
    }
  }

  if (error) {
    return (
      <section className="flex-1 min-w-0 h-full flex items-center justify-center bg-[#09090b] p-6">
        <p className="font-mono text-xs text-rose-400">
          Failed to load event: {error}
        </p>
      </section>
    );
  }

  if (loading && !event) {
    return (
      <section className="flex-1 min-w-0 h-full flex items-center justify-center bg-[#09090b] p-6">
        <p className="font-mono text-xs text-zinc-500">Loading event...</p>
      </section>
    );
  }

  if (!event) {
    return (
      <section className="flex-1 min-w-0 h-full flex items-center justify-center bg-[#09090b] p-6">
        <div className="text-center space-y-1.5">
          <p className="text-xs text-zinc-400">No event selected.</p>
          <p className="font-mono text-[11px] text-zinc-600">
            Select a captured request from the feed or click Simulate.
          </p>
        </div>
      </section>
    );
  }

  const sigState = normalizeSignatureState(event.signatureValid);

  return (
    <section className="flex-1 min-w-0 h-full min-h-0 flex flex-col bg-[#09090b]">
      {/* Metadata & Actions Header */}
      <div className="px-4 py-2.5 border-b border-zinc-800 bg-[#0b0b0e] flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2 font-mono text-xs min-w-0">
            <span className={`font-semibold shrink-0 ${methodColorClass(event.method)}`}>
              {event.method.toUpperCase()}
            </span>
            <span className="text-zinc-200 truncate">
              {event.path}
              {queryString && <span className="text-zinc-500">{queryString}</span>}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] text-zinc-500 tabular-nums">
            <span>{formatTimestamp(event.createdAt)}</span>
            <span>{formatBytes(event.sizeBytes)}</span>
            {event.contentType && <span className="truncate max-w-[220px]">{event.contentType}</span>}
            {event.sourceIp && <span>{event.sourceIp}</span>}
            {sigState === 'valid' && <span className="text-emerald-400">sig:ok</span>}
            {sigState === 'invalid' && <span className="text-rose-400">sig:fail</span>}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleCopyCurl}
            className="h-7 px-2.5 flex items-center gap-1.5 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 hover:border-zinc-700 rounded text-xs text-zinc-200 transition-colors"
            title="Copy cURL command (sensitive headers redacted)"
          >
            {copiedCurl ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                <span className="text-emerald-400">Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5 text-zinc-400" />
                <span>Copy cURL</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onOpenReplay}
            className="h-7 px-2.5 flex items-center gap-1.5 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 hover:border-zinc-700 rounded text-xs text-zinc-200 transition-colors"
            title="Replay this request to a target URL"
          >
            <Send className="h-3.5 w-3.5 text-zinc-400" />
            <span>Replay</span>
          </button>

          <button
            type="button"
            onClick={onDelete}
            disabled={deleting}
            className="h-7 px-2 flex items-center gap-1 bg-transparent hover:bg-rose-500/10 border border-zinc-800 hover:border-rose-500/40 rounded text-xs text-zinc-400 hover:text-rose-300 transition-colors disabled:opacity-40"
            title="Delete this event"
            aria-label="Delete event"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span className="hidden md:inline">Delete</span>
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="h-9 px-4 border-b border-zinc-800 bg-[#0b0b0e] flex items-center gap-5 shrink-0">
        {TABS.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              className={`h-full text-xs font-medium border-b-2 transition-colors ${
                isActive
                  ? 'border-emerald-500 text-zinc-100'
                  : 'border-transparent text-zinc-500 hover:text-zinc-300'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Tab Body (independent scroll) */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        {activeTab === 'body' && <BodyViewer event={event} />}

        {activeTab === 'headers' && (
          <div className="p-4 space-y-5">
            <div>
              <h3 className="font-mono text-[11px] uppercase tracking-wider text-zinc-500 mb-2">
                Request Headers ({headerEntries.length})
              </h3>
              <div className="border border-zinc-800 rounded overflow-hidden">
                <table className="w-full border-collapse font-mono text-xs">
                  <thead>
                    <tr className="bg-zinc-900/70 border-b border-zinc-800 text-left text-zinc-500">
                      <th className="px-3 py-1.5 font-medium w-1/3">Header</th>
                      <th className="px-3 py-1.5 font-medium">Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {headerEntries.map(([key, val]) => {
                      const isRedacted = REDACTED_HEADERS.has(key.toLowerCase());
                      const displayVal = Array.isArray(val) ? val.join(', ') : val;
                      return (
                        <tr
                          key={key}
                          className="border-b last:border-b-0 border-zinc-800/70"
                        >
                          <td className="px-3 py-1.5 text-zinc-400 align-top break-all">
                            {key}
                          </td>
                          <td
                            className={`px-3 py-1.5 align-top break-all ${
                              isRedacted ? 'text-amber-400/80 italic' : 'text-zinc-200'
                            }`}
                          >
                            {displayVal}
                          </td>
                        </tr>
                      );
                    })}
                    {headerEntries.length === 0 && (
                      <tr>
                        <td colSpan={2} className="px-3 py-2 text-zinc-600">
                          No headers captured.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <p className="mt-2 text-[11px] text-zinc-600">
                Sensitive headers (authorization, cookie, set-cookie, x-api-key,
                proxy-authorization) are redacted in API responses, SSE, and cURL output.
              </p>
            </div>

            {queryEntries.length > 0 && (
              <div>
                <h3 className="font-mono text-[11px] uppercase tracking-wider text-zinc-500 mb-2">
                  Query Parameters ({queryEntries.length})
                </h3>
                <div className="border border-zinc-800 rounded overflow-hidden">
                  <table className="w-full border-collapse font-mono text-xs">
                    <tbody>
                      {queryEntries.map(([k, v], idx) => (
                        <tr
                          key={`${k}-${idx}`}
                          className="border-b last:border-b-0 border-zinc-800/70"
                        >
                          <td className="px-3 py-1.5 text-sky-300 w-1/3 align-top break-all">
                            {k}
                          </td>
                          <td className="px-3 py-1.5 text-zinc-200 align-top break-all">
                            {v}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'raw' && (
          <div className="p-4">
            <pre className="p-3 bg-zinc-900/60 border border-zinc-800 rounded font-mono text-xs text-zinc-200 whitespace-pre-wrap break-all leading-5 overflow-x-auto">
              {rawHttpText}
            </pre>
          </div>
        )}

        {activeTab === 'diff' && (
          <DiffViewer
            currentEvent={event}
            previousEvent={previousEvent}
            hasPreviousEvent={hasPreviousEvent}
            diffDisabledByFilter={diffDisabledByFilter}
            loadingPrevious={loadingPrevious}
            error={previousError}
          />
        )}
      </div>
    </section>
  );
}
